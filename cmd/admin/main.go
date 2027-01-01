package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/nuroqzavitex/payments/internal/admin"
	"github.com/nuroqzavitex/payments/internal/platform/authn"
	"github.com/nuroqzavitex/payments/internal/platform/config"
	"github.com/nuroqzavitex/payments/internal/platform/health"
	"github.com/nuroqzavitex/payments/internal/platform/logging"
	"github.com/nuroqzavitex/payments/internal/platform/mtls"
	"github.com/nuroqzavitex/payments/internal/platform/telemetry"
	web "github.com/nuroqzavitex/payments/web/admin"
	"github.com/prometheus/client_golang/prometheus/promhttp"
	"go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp"
)

// version is stamped at build time: go build -ldflags "-X main.version=v1.2.3".
var version = "dev"

func main() {
	healthcheck := flag.Bool("healthcheck", false, "exit 0 if the service is ready: for Docker")
	flag.Parse()
	cfg, err := loadConfig(config.New(os.LookupEnv))
	if err != nil {
		// There's no logger yet: its settings are part of the configuration.
		fmt.Fprintln(os.Stderr, "admin:", err)
		os.Exit(2)
	}
	// Docker's health check: the binary checks itself, then exits.
	if *healthcheck {
		if err := health.Probe(cfg.MetricsAddr); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	logger := logging.New(os.Stdout, logging.Options{
		Service: "admin",
		Version: version,
		Level:   cfg.LogLevel,
		Format:  cfg.LogFormat,
	})
	slog.SetDefault(logger)
	logger.Info("starting", "env", cfg.Env, "log_level", cfg.LogLevel.String())

	// Traces go to the collector in OTEL_EXPORTER_OTLP_ENDPOINT, if there is one.
	stopTracing, err := telemetry.Setup(context.Background(),
		telemetry.Options{Service: "admin", Version: version, Env: cfg.Env})
	if err != nil {
		logger.Error("telemetry", "err", err)
		os.Exit(1)
	}
	pub, err := authn.ReadPublicKey(cfg.PublicKeyFile)
	if err != nil {
		logger.Error("read auth public key", "err", err)
		os.Exit(1)
	}
	// The ops certificate: the internal APIs only answer to it.
	certs, err := mtls.Load(cfg.TLSDir)
	if err != nil {
		logger.Error("load certificates", "err", err)
		os.Exit(1)
	}
	// Each service must prove its own name.
	transport := func(server string) http.RoundTripper {
		t := http.DefaultTransport.(*http.Transport).Clone()
		t.TLSClientConfig = certs.Client(server)
		t.ResponseHeaderTimeout = 10 * time.Second
		return t
	}
	app := web.App()
	if _, err := fs.Stat(app, "index.html"); err != nil {
		logger.Warn("the web app isn't in this build: run make web, then build again")
	}

	srv := &http.Server{
		Addr: cfg.HTTPAddr,
		Handler: admin.New(admin.Config{
			Auth: admin.GatewayAuth{
				BaseURL: cfg.GatewayURL.String(),
				Client: &http.Client{
					Timeout:   5 * time.Second,
					Transport: otelhttp.NewTransport(http.DefaultTransport),
				},
			},
			Verifier:          authn.NewVerifier(pub),
			Sessions:          admin.NewSessions(cfg.SessionIdle, cfg.SessionMax),
			Transfer:          cfg.TransferURL,
			TransferTransport: transport("transfer"),
			Wallet:            cfg.WalletURL,
			WalletTransport:   transport("wallet"),
			App:               app,
			Secure:            cfg.Env == "production",
			Logger:            logger,
		}),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    16 << 10,
		ErrorLog:          slog.NewLogLogger(logger.Handler(), slog.LevelWarn),
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	// Metrics and probes, on a port of their own, like the gateway's. They
	// check none of the services behind us: the app says which one is down.
	probes := health.New(logger, nil)
	ops := http.NewServeMux()
	ops.Handle("GET /metrics", promhttp.Handler())
	probes.Register(ops)
	metrics := &http.Server{Addr: cfg.MetricsAddr, Handler: ops, ReadHeaderTimeout: 5 * time.Second}
	serve := func(name string, s *http.Server) {
		logger.Info(name+" listening", "addr", s.Addr)
		if err := s.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error(name+" failed", "err", err)
			os.Exit(1)
		}
	}
	go serve("metrics server", metrics)
	go serve("admin", srv)

	<-ctx.Done()
	logger.Info("shutting down gracefully")
	probes.Drain(cfg.DrainDelay)
	shutdownCtx, cancel := context.WithTimeout(context.Background(), cfg.ShutdownTimeout)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		logger.Error("shutdown failed", "err", err)
	}
	metrics.Shutdown(shutdownCtx)
	logger.Info("server stopped")
	// Last, the spans still waiting in the batch.
	if err := stopTracing(shutdownCtx); err != nil {
		logger.Error("flush traces", "err", err)
	}
}

package main

import (
	"log/slog"
	"net/url"
	"time"

	"github.com/nuroqzavitex/payments/internal/platform/config"
	"github.com/nuroqzavitex/payments/internal/platform/logging"
)

// Config is everything the admin service reads from its environment.
type Config struct {
	Env             string // development or production
	HTTPAddr        string
	MetricsAddr     string
	ShutdownTimeout time.Duration
	DrainDelay      time.Duration // how long readiness fails before we stop
	LogLevel        slog.Level
	LogFormat       string
	PublicKeyFile   string
	GatewayURL      *url.URL // the public API, where reviewers sign in
	TransferURL     *url.URL // the transfer service's internal API, over mTLS
	WalletURL       *url.URL // the wallet's internal API, over mTLS
	TLSDir          string   // the ops certificate: what lets us call them
	SessionIdle     time.Duration
	SessionMax      time.Duration
}

// loadConfig reads the configuration. Everything has a sensible default except
// secrets, and every missing or invalid variable is reported at once.
func loadConfig(env *config.Env) (Config, error) {
	c := Config{
		Env:             env.OneOf("APP_ENV", "development", "development", "production"),
		HTTPAddr:        env.String("ADMIN_HTTP_ADDR", ":8086"),
		MetricsAddr:     env.String("ADMIN_METRICS_ADDR", ":9086"),
		ShutdownTimeout: env.Duration("ADMIN_SHUTDOWN_TIMEOUT", 10*time.Second),
		DrainDelay:      env.Duration("ADMIN_DRAIN_DELAY", 0),
		LogLevel:        config.Parse(env, "LOG_LEVEL", slog.LevelInfo, logging.ParseLevel),
		PublicKeyFile:   env.Required("ADMIN_AUTH_PUBLIC_KEY_FILE"),
		GatewayURL: config.Parse(env, "ADMIN_GATEWAY_URL",
			&url.URL{Scheme: "http", Host: "localhost:8080"}, url.Parse),
		TransferURL: config.Parse(env, "ADMIN_TRANSFER_URL",
			&url.URL{Scheme: "https", Host: "localhost:9083"}, url.Parse),
		WalletURL: config.Parse(env, "ADMIN_WALLET_URL",
			&url.URL{Scheme: "https", Host: "localhost:9091"}, url.Parse),
		TLSDir:      env.String("ADMIN_TLS_DIR", "secrets/tls/ops"),
		SessionIdle: env.Duration("ADMIN_SESSION_IDLE", 30*time.Minute),
		SessionMax:  env.Duration("ADMIN_SESSION_MAX", 12*time.Hour),
	}

	// Text logs for humans in development, JSON for log collectors in production.
	format := "text"
	if c.Env == "production" {
		format = "json"
	}
	c.LogFormat = env.OneOf("LOG_FORMAT", format, "text", "json")

	if c.SessionIdle <= 0 || c.SessionIdle > c.SessionMax {
		env.Invalid("ADMIN_SESSION_IDLE", "must be more than 0, and at most ADMIN_SESSION_MAX")
	}
	return c, env.Err()
}

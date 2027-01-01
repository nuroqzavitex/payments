package admin

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"

	"github.com/nuroqzavitex/payments/internal/platform/httpx"
	"go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp"
)

// newProxy sends /api/... to /internal/... on the service at target, with the
// reviewer's access token. The session cookie stays here.
func newProxy(target *url.URL, transport http.RoundTripper) http.Handler {
	return &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(target)
			pr.Out.URL.Path = "/internal" + strings.TrimPrefix(pr.In.URL.Path, "/api")
			pr.Out.URL.RawPath = "" // no route of ours has an escaped slash
			pr.Out.Header.Del("Cookie")
			token, _ := pr.In.Context().Value(tokenKey{}).(string)
			pr.Out.Header.Set("Authorization", "Bearer "+token)
			pr.Out.Header.Set(httpx.RequestIDHeader, httpx.RequestIDFrom(pr.In.Context()))
		},
		Transport: otelhttp.NewTransport(transport),
		// Our RequestID middleware already set it: don't send it twice.
		ModifyResponse: func(resp *http.Response) error {
			resp.Header.Del(httpx.RequestIDHeader)
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			switch {
			case errors.Is(err, context.Canceled): // the browser hung up
			case errors.Is(err, context.DeadlineExceeded):
				httpx.Error(w, r, errTimeout)
			default:
				slog.WarnContext(r.Context(), "upstream unavailable", "err", err)
				httpx.Error(w, r, errUnavailable)
			}
		},
	}
}

package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
)

var accessTeamName = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.cloudflareaccess\.com$`)

func runAccess(ctx context.Context, team, audience, publicOrigin, target string, port int) error {
	if !accessTeamName.MatchString(team) || audience == "" || port < 1024 || port > 65535 {
		return errors.New("invalid Cloudflare team, application audience or loopback port")
	}
	origin, err := url.Parse(publicOrigin)
	if err != nil || origin.Scheme != "https" || origin.Host == "" {
		return errors.New("invalid Cloudflare HTTPS origin")
	}
	backend, err := url.Parse(target)
	if err != nil || backend.Scheme != "http" || backend.Hostname() != "127.0.0.1" || backend.Port() == "" {
		return errors.New("invalid Chrona Web loopback target")
	}
	issuer := "https://" + team
	keyContext := oidc.ClientContext(ctx, &http.Client{Timeout: 5 * time.Second, CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
		return http.ErrUseLastResponse
	}})
	keys := oidc.NewRemoteKeySet(keyContext, issuer+"/cdn-cgi/access/certs")
	verifier := oidc.NewVerifier(issuer, keys, &oidc.Config{ClientID: audience, SupportedSigningAlgs: []string{oidc.RS256}})
	server := &http.Server{ReadHeaderTimeout: 10 * time.Second, Handler: requireAccess(origin.Host, verifier, proxyToWeb(origin, backend))}
	listener, err := net.Listen("tcp4", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
	if err != nil {
		return fmt.Errorf("opening Cloudflare loopback listener: %w", err)
	}
	defer listener.Close()
	fmt.Println("DEVICE_ACCESS_READY")
	go func() {
		<-ctx.Done()
		_ = server.Close()
	}()
	if err := server.Serve(listener); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

func requireAccess(host string, verifier *oidc.IDTokenVerifier, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assertion := r.Header.Values("Cf-Access-Jwt-Assertion")
		if r.Host != host || len(assertion) != 1 || len(assertion[0]) > 16384 {
			http.Error(w, "Cloudflare Access required", http.StatusForbidden)
			return
		}
		if _, err := verifier.Verify(r.Context(), assertion[0]); err != nil {
			http.Error(w, "Cloudflare Access required", http.StatusForbidden)
			return
		}
		r.Header.Del("Cf-Access-Jwt-Assertion")
		next.ServeHTTP(w, r)
	})
}

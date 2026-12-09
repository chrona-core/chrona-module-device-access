package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"tailscale.com/tsnet"
)

func proxyToWeb(origin, target *url.URL) *httputil.ReverseProxy {
	return &httputil.ReverseProxy{Rewrite: func(request *httputil.ProxyRequest) {
		request.SetURL(target)
		request.Out.Host = origin.Host
		request.Out.Header.Set("X-Forwarded-Host", origin.Host)
		request.Out.Header.Set("X-Forwarded-Proto", "https")
	}}
}

func run(ctx context.Context, state, hostname, publicOrigin, target string, serve bool) error {
	if err := os.MkdirAll(state, 0700); err != nil {
		return err
	}
	node := &tsnet.Server{
		Dir: state, Hostname: hostname,
		Logf:     func(string, ...any) {},
		UserLogf: func(format string, args ...any) { fmt.Printf(format+"\n", args...) },
	}
	defer node.Close()
	loginCtx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	status, err := node.Up(loginCtx)
	if err != nil {
		return fmt.Errorf("connecting to Tailscale: %w", err)
	}
	dnsName := strings.TrimSuffix(status.Self.DNSName, ".")
	if dnsName == "" {
		return fmt.Errorf("Tailscale did not provide a DNS name")
	}
	if err := os.WriteFile(filepath.Join(state, "dns-name"), []byte(dnsName), 0600); err != nil {
		return err
	}
	if publicOrigin == "" {
		return nil
	}
	origin, err := url.Parse(publicOrigin)
	if err != nil || origin.Scheme != "https" || origin.Host != dnsName || origin.Path != "" {
		return fmt.Errorf("Tailscale's DNS name changed to %s. Publish again to use the new name", dnsName)
	}
	backend, err := url.Parse(target)
	if err != nil || backend.Scheme != "http" || backend.Hostname() != "127.0.0.1" || backend.Port() == "" {
		return fmt.Errorf("invalid Chrona Web loopback target")
	}
	var listener net.Listener
	if serve {
		listener, err = node.ListenTLS("tcp", ":443")
	} else {
		listener, err = node.ListenFunnel("tcp", ":443")
	}
	if err != nil {
		return fmt.Errorf("opening Tailscale listener: %w", err)
	}
	defer listener.Close()
	fmt.Println("DEVICE_ACCESS_READY")
	proxy := proxyToWeb(origin, backend)
	server := &http.Server{ReadHeaderTimeout: 10 * time.Second, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != origin.Host {
			http.Error(w, "Unexpected host", http.StatusMisdirectedRequest)
			return
		}
		proxy.ServeHTTP(w, r)
	})}
	go func() {
		<-ctx.Done()
		_ = server.Close()
	}()
	if err := server.Serve(listener); err != http.ErrServerClosed && err != net.ErrClosed {
		return err
	}
	return nil
}

func main() {
	state := flag.String("state", "", "private directory for node state")
	hostname := flag.String("hostname", "", "Tailscale node name")
	origin := flag.String("origin", "", "Chrona's public HTTPS origin")
	target := flag.String("target", "", "Chrona Web loopback URL")
	serve := flag.Bool("serve", false, "allow tailnet connections only")
	accessTeam := flag.String("access-team", "", "Cloudflare Access team hostname")
	accessAudience := flag.String("access-audience", "", "Cloudflare Access application audience")
	accessPort := flag.Int("access-port", 0, "reserved loopback port for cloudflared")
	flag.Parse()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if *accessTeam != "" {
		if err := runAccess(ctx, *accessTeam, *accessAudience, *origin, *target, *accessPort); err != nil {
			fmt.Fprintf(os.Stderr, "DEVICE_ACCESS_ERROR: %s\n", err)
			os.Exit(1)
		}
		return
	}
	if *state == "" || *hostname == "" {
		log.Fatal("-state and -hostname are required")
	}
	// Device Access enrolls through the owner's browser.
	_ = os.Unsetenv("TS_AUTHKEY")
	_ = os.Unsetenv("TS_AUTH_KEY")
	if err := run(ctx, *state, *hostname, *origin, *target, *serve); err != nil {
		fmt.Fprintf(os.Stderr, "DEVICE_ACCESS_ERROR: %s\n", err)
		os.Exit(1)
	}
}

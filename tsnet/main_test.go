package main

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
)

func TestProxyPreservesPublicOrigin(t *testing.T) {
	origin, _ := url.Parse("https://chrona-chino.example.ts.net")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != origin.Host || r.Header.Get("X-Forwarded-Host") != origin.Host || r.Header.Get("X-Forwarded-Proto") != "https" {
			t.Error("backend did not receive the configured HTTPS origin")
		}
		if r.Header.Get("Forwarded") != "" || r.Header.Get("X-Forwarded-For") != "" {
			t.Error("backend received client-supplied forwarding headers")
		}
		if r.Header.Get("Cookie") != "session=test" || r.URL.RequestURI() != "/api/web/auth/status?check=1" {
			t.Error("backend did not receive the browser session and original request URL")
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()
	target, _ := url.Parse(server.URL)
	req := httptest.NewRequest(http.MethodGet, origin.String()+"/api/web/auth/status?check=1", nil)
	req.Header.Set("X-Forwarded-Host", "spoof.example")
	req.Header.Set("X-Forwarded-Proto", "http")
	req.Header.Set("X-Forwarded-For", "127.0.0.1")
	req.Header.Set("Forwarded", "host=spoof.example;proto=http")
	req.Header.Set("Cookie", "session=test")
	response := httptest.NewRecorder()
	proxyToWeb(origin, target).ServeHTTP(response, req)
	if response.Code != http.StatusNoContent {
		t.Fatalf("proxy responded with %d", response.Code)
	}
}

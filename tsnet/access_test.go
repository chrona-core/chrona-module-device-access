package main

import (
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"
)

func TestAccessRequiresTokenForThisApplication(t *testing.T) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := jose.NewSigner(jose.SigningKey{Algorithm: jose.RS256, Key: key}, nil)
	if err != nil {
		t.Fatal(err)
	}
	const host, issuer = "chrona.example.com", "https://example.cloudflareaccess.com"
	verifier := oidc.NewVerifier(issuer, &oidc.StaticKeySet{PublicKeys: []crypto.PublicKey{&key.PublicKey}}, &oidc.Config{ClientID: "chrona"})
	handler := requireAccess(host, verifier, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Cf-Access-Jwt-Assertion") != "" {
			t.Error("Access token reached the backend")
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	for _, tc := range []struct {
		name, audience string
		expires        time.Time
		want           int
	}{
		{"missing", "", time.Time{}, http.StatusForbidden},
		{"other application", "other", time.Now().Add(time.Minute), http.StatusForbidden},
		{"expired", "chrona", time.Now().Add(-time.Hour), http.StatusForbidden},
		{"valid", "chrona", time.Now().Add(time.Minute), http.StatusNoContent},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest(http.MethodGet, "https://"+host+"/", nil)
			if tc.audience != "" {
				token, err := jwt.Signed(signer).Claims(jwt.Claims{Issuer: issuer, Subject: "visitor", Audience: jwt.Audience{tc.audience}, Expiry: jwt.NewNumericDate(tc.expires)}).Serialize()
				if err != nil {
					t.Fatal(err)
				}
				r.Header.Set("Cf-Access-Jwt-Assertion", token)
			}
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, r)
			if w.Code != tc.want {
				t.Fatalf("HTTP %d, want %d", w.Code, tc.want)
			}
		})
	}
}

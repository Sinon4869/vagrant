package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

func TestCheckRemoteVerifiesProtocolWithoutFollowingRedirects(t *testing.T) {
	var redirected atomic.Int32
	sink := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { redirected.Add(1) }))
	defer sink.Close()
	for _, tc := range []struct {
		name, response string
		redirect       bool
		want           bool
	}{
		{"valid", `{"protocol":"vagrant-ade","version":1}`, false, true},
		{"unsupported", `{"protocol":"vagrant-ade","version":999}`, false, false},
		{"wrong service", `{"protocol":"other","version":1}`, false, false},
		{"redirect", "", true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/api/health" {
					http.NotFound(w, r)
					return
				}
				if tc.redirect {
					http.Redirect(w, r, sink.URL, http.StatusFound)
					return
				}
				_, _ = io.WriteString(w, tc.response)
			}))
			defer fake.Close()
			if err := checkRemote(fake.URL); (err == nil) != tc.want {
				t.Fatalf("checkRemote: %v, want success=%t", err, tc.want)
			}
		})
	}
	if redirected.Load() != 0 {
		t.Fatal("client followed a redirect outside the chosen endpoint")
	}
	for _, url := range []string{"http://192.0.2.1:4312", "http://localhost:4312", "http://127.0.0.1:04312", "http://127.0.0.1:4312/path", "http://u@127.0.0.1:4312", "http://127.0.0.1:4312?other=1"} {
		if err := checkRemote(url); err == nil {
			t.Fatalf("accepted unsupported origin %q", url)
		}
	}
}

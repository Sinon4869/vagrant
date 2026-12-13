package main

import "testing"

func TestDesktopOrigin(t *testing.T) {
	origin := "http://127.0.0.1:4312"
	if !loopbackOrigin(origin) || !sameOrigin(origin+"/workspace?x=1", origin) {
		t.Fatal("valid origin rejected")
	}
	for _, raw := range []string{"http://127.0.0.1", "http://localhost:4312", "https://127.0.0.1:4312", "http://127.0.0.1.evil:4312", "http://u@127.0.0.1:4312", "file:///tmp/x", "http://127.0.0.1:70000", "http://127.0.0.1:4312/api"} {
		if loopbackOrigin(raw) {
			t.Fatalf("accepted handshake %q", raw)
		}
	}
	if !sameOrigin("http://127.0.0.1/workspace", "http://127.0.0.1:80") || sameOrigin("http://127.0.0.1/workspace", origin) {
		t.Fatal("default HTTP port normalization is incorrect")
	}
	if sameOrigin("http://127.0.0.1:4313", origin) {
		t.Fatal("different port accepted")
	}
}

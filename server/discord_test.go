package main

import (
	"encoding/json"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestPingDiscordPostsContent(t *testing.T) {
	got := make(chan string, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]string
		_ = json.NewDecoder(r.Body).Decode(&body)
		got <- body["content"]
		w.WriteHeader(http.StatusNoContent)
	}))
	defer srv.Close()

	pingDiscord(srv.URL, captchaMessage("192.168.1.223", "https://screen.example"), log.Default())
	select {
	case text := <-got:
		if !strings.Contains(text, "192.168.1.223") || !strings.Contains(text, "https://screen.example") {
			t.Fatalf("unexpected message %q", text)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("no ping arrived")
	}
}

func TestPingDiscordOffWithoutURL(t *testing.T) {
	pingDiscord("", "x", log.Default()) // must not panic or block
}

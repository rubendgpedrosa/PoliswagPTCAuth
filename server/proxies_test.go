package main

import (
	"io"
	"log"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestWorkerGetsTheProxyListOnConnectAndWhenItChanges(t *testing.T) {
	path := filepath.Join(t.TempDir(), "proxies.txt")
	if err := os.WriteFile(path, []byte("LOCAL\nhttp://a:1\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	app := NewApp(NewJobQueue(time.Minute), "", nil, log.New(io.Discard, "", 0), AppOptions{ProxiesPath: path})
	app.loadProxies()
	srv := httptest.NewServer(app.Handler())
	defer srv.Close()

	conn, _, err := dialWS(srv.URL, "")
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))

	var msg map[string]string
	if err := conn.ReadJSON(&msg); err != nil {
		t.Fatal(err)
	}
	if msg["type"] != "proxies" || msg["proxies"] != "LOCAL\nhttp://a:1\n" {
		t.Fatalf("on connect = %v", msg)
	}

	// Unchanged: nothing is sent. Changed (even to empty): the new list is sent.
	app.loadProxies()
	if err := os.WriteFile(path, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	app.loadProxies()
	if err := conn.ReadJSON(&msg); err != nil {
		t.Fatal(err)
	}
	if msg["type"] != "proxies" || msg["proxies"] != "" {
		t.Fatalf("after change = %v", msg)
	}

	// A file that cannot be read keeps the last list.
	_ = os.Remove(path)
	app.loadProxies()
	if got := app.proxiesFor(); got["proxies"] != "" {
		t.Fatalf("after a failed read = %v", got)
	}
}

func TestNoProxyListWithoutProxiesFile(t *testing.T) {
	app := NewApp(NewJobQueue(time.Minute), "", nil, log.New(io.Discard, "", 0))
	if app.proxiesFor() != nil {
		t.Fatal("a helper without PROXIES_FILE sent a list")
	}
}

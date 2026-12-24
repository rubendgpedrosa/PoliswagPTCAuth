package main

import (
	"io"
	"log"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

// proxiesTestApp makes a helper that reads the proxy list from path.
func proxiesTestApp(path string) *App {
	return NewApp(NewJobQueue(time.Minute), "", nil, log.New(io.Discard, "", 0), AppOptions{ProxiesPath: path})
}

// readProxies reads the next message and fails unless it is the proxy list want.
func readProxies(t *testing.T, conn *websocket.Conn, want string) {
	t.Helper()
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	var msg map[string]string
	if err := conn.ReadJSON(&msg); err != nil {
		t.Fatal(err)
	}
	if msg["type"] != "proxies" || msg["proxies"] != want {
		t.Fatalf("proxies message = %v, want %q", msg, want)
	}
}

// expectNoProxies fails when the helper sends anything within a short time.
func expectNoProxies(t *testing.T, conn *websocket.Conn) {
	t.Helper()
	_ = conn.SetReadDeadline(time.Now().Add(300 * time.Millisecond))
	var msg map[string]string
	if err := conn.ReadJSON(&msg); err == nil {
		t.Fatalf("helper sent %v, want nothing", msg)
	}
}

func TestWorkerGetsTheProxyListOnConnectAndWhenItChanges(t *testing.T) {
	path := filepath.Join(t.TempDir(), "proxies.txt")
	if err := os.WriteFile(path, []byte("LOCAL\nhttp://a:1\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	app := proxiesTestApp(path)
	app.loadProxies()
	srv := httptest.NewServer(app.Handler())
	defer srv.Close()

	conn, _, err := dialWS(srv.URL, "")
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	readProxies(t, conn, "LOCAL\nhttp://a:1\n")

	// Unchanged: nothing is sent.
	app.loadProxies()

	// Changed: the new list is sent.
	if err := os.WriteFile(path, []byte("LOCAL\nhttp://b:2\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	app.loadProxies()
	readProxies(t, conn, "LOCAL\nhttp://b:2\n")

	// A file that cannot be read keeps the last list.
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	app.loadProxies()
	expectNoProxies(t, conn)
	if got := app.proxiesFor(); got["proxies"] != "LOCAL\nhttp://b:2\n" {
		t.Fatalf("after a failed read = %v", got)
	}
}

func TestProxyFileWithoutUsableLineKeepsTheLastList(t *testing.T) {
	const lastList = "LOCAL\nhttp://a:1\n"
	cases := []struct {
		name string
		text string
	}{
		{"empty file", ""},
		{"comments only", "# my proxies\n\n   \n"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "proxies.txt")
			if err := os.WriteFile(path, []byte(lastList), 0o600); err != nil {
				t.Fatal(err)
			}
			app := proxiesTestApp(path)
			app.loadProxies()
			srv := httptest.NewServer(app.Handler())
			defer srv.Close()

			conn, _, err := dialWS(srv.URL, "")
			if err != nil {
				t.Fatal(err)
			}
			defer conn.Close()
			readProxies(t, conn, lastList)

			if err := os.WriteFile(path, []byte(c.text), 0o600); err != nil {
				t.Fatal(err)
			}
			app.loadProxies()
			expectNoProxies(t, conn)
			if got := app.proxiesFor(); got["proxies"] != lastList {
				t.Fatalf("after %s = %v", c.text, got)
			}
		})
	}
}

func TestLoginWithoutUsableProxyListIsRefusedUntilTheFileIsValid(t *testing.T) {
	path := filepath.Join(t.TempDir(), "proxies.txt")
	app := proxiesTestApp(path)
	app.loadProxies() // the file does not exist yet, so nothing can be read
	srv := httptest.NewServer(app.Handler())
	defer srv.Close()
	ext := stubExtension(t, srv.URL, func(job map[string]any) map[string]any {
		return map[string]any{"status": "SUCCESS", "login_code": "code-for-" + job["username"].(string)}
	})
	defer ext.Close()

	res, body := postLogin(t, srv.URL, JobPayload{Username: "ash", Password: "pw", URL: testJobURL}, nil)
	if res.StatusCode != 500 || body["status"] != "ERROR" {
		t.Fatalf("without a list: %d %+v, want 500 ERROR", res.StatusCode, body)
	}
	if n := app.queue.Pending(); n != 0 {
		t.Fatalf("a login was queued without a proxy list (%d jobs pending)", n)
	}
	if snap := app.stats.Snapshot(); snap.Total != 0 {
		t.Fatalf("a login without a proxy list was recorded: %+v", snap)
	}

	if err := os.WriteFile(path, []byte("LOCAL\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	app.loadProxies()
	if got := app.proxiesFor(); got["proxies"] != "LOCAL\n" {
		t.Fatalf("after a valid file = %v", got)
	}

	res, body = postLogin(t, srv.URL, JobPayload{Username: "ash", Password: "pw", URL: testJobURL}, nil)
	if res.StatusCode != 200 || body["status"] != "SUCCESS" || body["login_code"] != "code-for-ash" {
		t.Fatalf("with a list: %d %+v", res.StatusCode, body)
	}
}

func TestLoginWithoutProxiesFileWorks(t *testing.T) {
	app := NewApp(NewJobQueue(2*time.Second), "", nil, log.New(io.Discard, "", 0))
	srv := httptest.NewServer(app.Handler())
	defer srv.Close()
	ext := stubExtension(t, srv.URL, func(job map[string]any) map[string]any {
		return map[string]any{"status": "SUCCESS", "login_code": "code-for-" + job["username"].(string)}
	})
	defer ext.Close()

	if app.proxiesFor() != nil {
		t.Fatal("a helper without PROXIES_FILE sent a list")
	}
	res, body := postLogin(t, srv.URL, JobPayload{Username: "ash", Password: "pw", URL: testJobURL}, nil)
	if res.StatusCode != 200 || body["status"] != "SUCCESS" {
		t.Fatalf("without PROXIES_FILE: %d %+v", res.StatusCode, body)
	}
}

func TestProxyListArrivesBeforeTheFirstJob(t *testing.T) {
	path := filepath.Join(t.TempDir(), "proxies.txt")
	if err := os.WriteFile(path, []byte("http://192.0.2.1:8080\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	app := proxiesTestApp(path)
	app.loadProxies()
	ts := httptest.NewServer(app.Handler())
	defer ts.Close()

	// Another login request can dispatch at any moment, also while a worker connects.
	stop := make(chan struct{})
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			select {
			case <-stop:
				return
			default:
				app.dispatch()
			}
		}
	}()
	defer func() { close(stop); <-done }()

	for i := 0; i < 20; i++ {
		app.queue.Add(JobPayload{Username: "a", Password: "b", URL: testJobURL})
		conn := openExtension(t, ts.URL)
		_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
		var msg map[string]any
		if err := conn.ReadJSON(&msg); err != nil {
			t.Fatal(err)
		}
		conn.Close()
		if msg["type"] != "proxies" {
			t.Fatalf("connection %d: first message is %q, want the proxy list", i, msg["type"])
		}
		waitFor(t, func() bool { return app.workerCount() == 0 })
	}
}

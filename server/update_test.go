package main

import (
	"context"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestVersionNewer(t *testing.T) {
	cases := []struct {
		candidate, current string
		want               bool
	}{
		{"1.2.0", "1.1.1", true},
		{"1.1.1", "1.1.1", false},
		{"1.1.0", "1.1.1", false},
		{"1.10.0", "1.9.9", true},
		{"2.0", "1.9.9", true},
		{"v1.2.0", "1.1.1", true},
		{"1.2.0", "v1.2.0", false},
		{"1.2.0-beta", "1.2.0", false},
		// Not versions: never an alarm.
		{"Poliswag Passport", "1.0.0", false},
		{"", "1.0.0", false},
		{"1.2.0", "dev", false},
		{"1.2.3.4", "1.0.0", false},
	}
	for _, c := range cases {
		if got := versionNewer(c.candidate, c.current); got != c.want {
			t.Errorf("versionNewer(%q, %q) = %v, want %v", c.candidate, c.current, got, c.want)
		}
	}
}

func TestUpdateCheckerReadsLatestRelease(t *testing.T) {
	tag := `{"tag_name":"v1.3.0","name":"ignored"}`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, tag)
	}))
	defer srv.Close()

	var told []string
	u := NewUpdateChecker("1.2.0", log.New(io.Discard, "", 0), func(latest string) { told = append(told, latest) })
	u.url = srv.URL
	if u.Latest() != "" {
		t.Fatalf("latest before any check = %q, want empty", u.Latest())
	}
	u.check(context.Background())
	u.check(context.Background()) // same answer: nobody is told twice
	if u.Latest() != "1.3.0" || len(told) != 1 || told[0] != "1.3.0" {
		t.Fatalf("latest = %q, told = %v", u.Latest(), told)
	}

	// A release whose tag is not a version (the project has one) is ignored.
	tag = `{"tag_name":"Poliswag Passport"}`
	u.check(context.Background())
	if u.Latest() != "1.3.0" || len(told) != 1 {
		t.Fatalf("after a bad tag: latest = %q, told = %v", u.Latest(), told)
	}
}

func TestUpdateCheckerKeepsQuietWhenTheCheckFails(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "rate limited", http.StatusForbidden)
	}))
	defer srv.Close()
	u := NewUpdateChecker("1.2.0", log.New(io.Discard, "", 0), func(string) { t.Fatal("told about a failed check") })
	u.url = srv.URL
	u.check(context.Background())
	if u.Latest() != "" {
		t.Fatalf("latest = %q, want empty", u.Latest())
	}
}

func TestNilUpdateCheckerHasNoLatest(t *testing.T) {
	var u *UpdateChecker
	if u.Latest() != "" {
		t.Fatal("a disabled checker must report no latest version")
	}
}

func TestWorkerIsToldTheVersionsOnConnectAndOnChange(t *testing.T) {
	updates := NewUpdateChecker("1.2.0", log.New(io.Discard, "", 0), nil)
	updates.latest = "1.3.0"
	app := NewApp(NewJobQueue(time.Minute), "", nil, log.New(io.Discard, "", 0), AppOptions{
		Version: "1.2.0",
		Updates: updates,
	})
	srv := httptest.NewServer(app.Handler())
	defer srv.Close()

	conn, _, err := dialWS(srv.URL, "")
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))

	var msg wsMessage
	if err := conn.ReadJSON(&msg); err != nil {
		t.Fatal(err)
	}
	if msg.Type != "info" || msg.HelperVersion != "1.2.0" || msg.LatestVersion != "1.3.0" {
		t.Fatalf("first message = %+v", msg)
	}

	updates.latest = "1.4.0"
	app.BroadcastInfo()
	if err := conn.ReadJSON(&msg); err != nil {
		t.Fatal(err)
	}
	if msg.Type != "info" || msg.LatestVersion != "1.4.0" {
		t.Fatalf("after a new release = %+v", msg)
	}
}

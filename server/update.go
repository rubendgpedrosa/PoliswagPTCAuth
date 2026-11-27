package main

import (
	"context"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

// The app and the extension never ask the internet about versions themselves: the
// helper asks once a day and tells its workers over the connection they already
// have. The request carries nothing about the user; it is a plain GET of the
// project's public release page data.
const (
	latestReleaseURL  = "https://api.github.com/repos/rubendgpedrosa/PoliswagPTCAuth/releases/latest"
	releasesPageURL   = "https://github.com/rubendgpedrosa/PoliswagPTCAuth/releases/latest"
	updateCheckEvery  = 24 * time.Hour
	updateCheckFirst  = 15 * time.Second
	updateHTTPTimeout = 15 * time.Second
)

// UpdateChecker remembers the newest released version it has seen.
type UpdateChecker struct {
	url      string
	current  string
	client   *http.Client
	logger   *log.Logger
	onChange func(latest string)

	mu     sync.Mutex
	latest string
}

func NewUpdateChecker(current string, logger *log.Logger, onChange func(latest string)) *UpdateChecker {
	return &UpdateChecker{
		url:      latestReleaseURL,
		current:  current,
		client:   &http.Client{Timeout: updateHTTPTimeout},
		logger:   logger,
		onChange: onChange,
	}
}

// Latest is the newest released version seen so far, or "" before the first answer.
func (u *UpdateChecker) Latest() string {
	if u == nil {
		return ""
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.latest
}

// Run checks shortly after start and then once a day, until ctx ends.
func (u *UpdateChecker) Run(ctx context.Context) {
	timer := time.NewTimer(updateCheckFirst)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
			u.check(ctx)
			timer.Reset(updateCheckEvery)
		}
	}
}

func (u *UpdateChecker) check(ctx context.Context) {
	latest, err := fetchLatestVersion(ctx, u.client, u.url)
	if err != nil {
		// Offline or rate limited: not worth a line every day. Try again tomorrow.
		return
	}
	u.mu.Lock()
	changed := latest != u.latest
	u.latest = latest
	u.mu.Unlock()
	if !changed {
		return
	}
	if versionNewer(latest, u.current) {
		u.logger.Printf("[update] version %s is available (this helper is %s): %s", latest, u.current, releasesPageURL)
	}
	if u.onChange != nil {
		u.onChange(latest)
	}
}

func fetchLatestVersion(ctx context.Context, client *http.Client, url string) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "poliswag-passport")
	res, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return "", &updateStatusError{res.StatusCode}
	}
	var body struct {
		TagName string `json:"tag_name"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&body); err != nil {
		return "", err
	}
	version := strings.TrimPrefix(strings.TrimSpace(body.TagName), "v")
	if _, ok := parseVersion(version); !ok {
		return "", &updateStatusError{0}
	}
	return version, nil
}

type updateStatusError struct{ code int }

func (e *updateStatusError) Error() string { return "unexpected answer " + strconv.Itoa(e.code) }

// parseVersion reads "1.2.3" (a leading "v" and anything after "-" or "+" are
// ignored). ok is false for text that is not a version, such as a tag named
// "Poliswag Passport".
func parseVersion(s string) (parts [3]int, ok bool) {
	s = strings.TrimPrefix(strings.TrimSpace(s), "v")
	if i := strings.IndexAny(s, "-+"); i >= 0 {
		s = s[:i]
	}
	fields := strings.Split(s, ".")
	if s == "" || len(fields) > 3 {
		return parts, false
	}
	for i, f := range fields {
		n, err := strconv.Atoi(f)
		if err != nil || n < 0 {
			return parts, false
		}
		parts[i] = n
	}
	return parts, true
}

// versionNewer reports whether candidate is a later version than current. Text that
// is not a version is never newer, so a bad answer cannot raise a false alarm.
func versionNewer(candidate, current string) bool {
	a, okA := parseVersion(candidate)
	b, okB := parseVersion(current)
	if !okA || !okB {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return a[i] > b[i]
		}
	}
	return false
}

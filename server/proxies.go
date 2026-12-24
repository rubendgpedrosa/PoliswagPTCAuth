package main

import (
	"context"
	"os"
	"strings"
	"time"
)

// proxiesCheckInterval is how often the helper reads PROXIES_FILE again.
const proxiesCheckInterval = 30 * time.Second

// loadProxies reads PROXIES_FILE and, when its text changed, sends the new list to
// every connected worker. A file that cannot be read, or that has no usable line,
// keeps the last list.
func (a *App) loadProxies() {
	if a.proxiesPath == "" {
		return
	}
	raw, err := os.ReadFile(a.proxiesPath)
	if err != nil {
		a.logger.Printf("[proxies] cannot read %s: %v", a.proxiesPath, err)
		return
	}
	text := string(raw)
	if !usableProxyLine(text) {
		// The file can be empty for a moment while someone saves it. An empty list
		// would put every worker on its own address, so keep the last list.
		a.mu.Lock()
		first := !a.proxiesNoLine
		a.proxiesNoLine = true
		a.mu.Unlock()
		if first {
			a.logger.Printf("[proxies] %s has no usable line, keeping the last list", a.proxiesPath)
		}
		return
	}
	a.mu.Lock()
	changed := !a.proxiesLoaded || text != a.proxies
	a.proxies, a.proxiesLoaded, a.proxiesNoLine = text, true, false
	workers := make([]*workerConn, 0, len(a.workers))
	for _, wc := range a.workers {
		workers = append(workers, wc)
	}
	a.mu.Unlock()
	if !changed {
		return
	}
	a.logger.Printf("[proxies] new list from %s, sent to %d worker(s)", a.proxiesPath, len(workers))
	for _, wc := range workers {
		_ = wc.send(proxiesMessage(text))
	}
}

// usableProxyLine reports whether text has a line that names a proxy or LOCAL.
func usableProxyLine(text string) bool {
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		if line != "" && !strings.HasPrefix(line, "#") {
			return true
		}
	}
	return false
}

// WatchProxies reads PROXIES_FILE every proxiesCheckInterval, until ctx ends. The
// caller does the first read, before the HTTP server accepts a login.
func (a *App) WatchProxies(ctx context.Context) {
	if a.proxiesPath == "" {
		return
	}
	t := time.NewTicker(proxiesCheckInterval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			a.loadProxies()
		}
	}
}

// proxiesFor is the message a worker gets when it connects, or nil when the helper has
// no usable list (PROXIES_FILE unset, or never read with a usable line): login requests
// are then answered with ERROR.
func (a *App) proxiesFor() map[string]string {
	a.mu.Lock()
	defer a.mu.Unlock()
	if !a.proxiesLoaded {
		return nil
	}
	return proxiesMessage(a.proxies)
}

// proxiesMessage carries the list as text, one proxy per line, as the worker's own
// proxies box takes it. A list with a LOCAL line uses the worker's own connection.
func proxiesMessage(text string) map[string]string {
	return map[string]string{"type": "proxies", "proxies": text}
}

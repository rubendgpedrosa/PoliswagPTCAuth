package main

import (
	"context"
	"os"
	"time"
)

// proxiesCheckInterval is how often the helper reads PROXIES_FILE again.
const proxiesCheckInterval = 30 * time.Second

// loadProxies reads PROXIES_FILE and, when its text changed, sends the new list to
// every connected worker. A file that cannot be read keeps the last list.
func (a *App) loadProxies() {
	raw, err := os.ReadFile(a.proxiesPath)
	if err != nil {
		a.logger.Printf("[proxies] cannot read %s: %v", a.proxiesPath, err)
		return
	}
	text := string(raw)
	a.mu.Lock()
	changed := !a.proxiesLoaded || text != a.proxies
	a.proxies, a.proxiesLoaded = text, true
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

// WatchProxies reads PROXIES_FILE now and then every proxiesCheckInterval, until ctx ends.
func (a *App) WatchProxies(ctx context.Context) {
	if a.proxiesPath == "" {
		return
	}
	a.loadProxies()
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
// no list (PROXIES_FILE unset or not read yet): the worker then keeps its own.
func (a *App) proxiesFor() map[string]string {
	a.mu.Lock()
	defer a.mu.Unlock()
	if !a.proxiesLoaded {
		return nil
	}
	return proxiesMessage(a.proxies)
}

// proxiesMessage carries the list as text, one proxy per line, as the worker's own
// proxies box takes it. An empty list means the worker's own connection.
func proxiesMessage(text string) map[string]string {
	return map[string]string{"type": "proxies", "proxies": text}
}

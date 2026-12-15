package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
)

type Stats struct {
	Total      int64            `json:"total"`
	Success    int64            `json:"success"`
	Failed     int64            `json:"failed"`
	Challenges int64            `json:"challenges"`
	Timeouts   int64            `json:"timeouts"`
	Outcomes   map[string]int64 `json:"outcomes,omitempty"`
	Engines    map[string]int64 `json:"engines,omitempty"`
}

type StatsStore struct {
	mu      sync.Mutex
	writeMu sync.Mutex // serializes file writes so an older snapshot never lands last
	path    string
	stats   Stats
}

func NewStatsStore(path string) *StatsStore {
	s := &StatsStore{path: path}
	if path == "" {
		return s
	}
	data, err := os.ReadFile(path)
	if err == nil {
		_ = json.Unmarshal(data, &s.stats)
	}
	return s
}

func (s *StatsStore) Snapshot() Stats {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := s.stats
	if s.stats.Outcomes != nil {
		out.Outcomes = make(map[string]int64, len(s.stats.Outcomes))
		for k, v := range s.stats.Outcomes {
			out.Outcomes[k] = v
		}
	}
	if s.stats.Engines != nil {
		out.Engines = make(map[string]int64, len(s.stats.Engines))
		for k, v := range s.stats.Engines {
			out.Engines[k] = v
		}
	}
	return out
}

func (s *StatsStore) RecordStarted() {
	s.update(func(st *Stats) { st.Total++ })
}

func (s *StatsStore) RecordResult(status string, category ...string) {
	cat := ""
	if len(category) > 0 {
		cat = category[0]
	}
	if cat == "" {
		cat = strings.ToLower(status)
	}
	s.update(func(st *Stats) {
		if status == "SUCCESS" {
			st.Success++
		} else {
			st.Failed++
			if status == "TIMEOUT" {
				st.Timeouts++
			}
		}
		if st.Outcomes == nil {
			st.Outcomes = make(map[string]int64)
		}
		st.Outcomes[cat]++
	})
}

func (s *StatsStore) RecordEngine(engine string) {
	engine = strings.TrimSpace(engine)
	if engine == "" {
		return
	}
	if len(engine) > 80 {
		engine = engine[:80]
	}
	s.update(func(st *Stats) {
		if st.Engines == nil {
			st.Engines = make(map[string]int64)
		}
		st.Engines[engine]++
	})
}

func (s *StatsStore) RecordChallenge() {
	s.update(func(st *Stats) { st.Challenges++ })
}

func (s *StatsStore) update(fn func(*Stats)) {
	s.mu.Lock()
	fn(&s.stats)
	path := s.path
	s.mu.Unlock()

	if path == "" {
		return
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	snapshot := s.Snapshot() // latest state, taken while holding the write lock
	_ = os.MkdirAll(filepath.Dir(path), 0o700)
	tmp := path + ".tmp"
	data, err := json.MarshalIndent(snapshot, "", "  ")
	if err != nil {
		return
	}
	if err := os.WriteFile(tmp, data, 0o600); err == nil {
		_ = os.Rename(tmp, path)
	}
}

func defaultStateDir() string {
	if dir := os.Getenv("POLISWAG_STATE_DIR"); dir != "" {
		return dir
	}
	if runtime.GOOS == "windows" {
		if dir := os.Getenv("LOCALAPPDATA"); dir != "" {
			return filepath.Join(dir, "PoliswagPTCAuth")
		}
	}
	if runtime.GOOS == "linux" {
		if dir := os.Getenv("XDG_STATE_HOME"); dir != "" {
			return filepath.Join(dir, "poliswag-passport")
		}
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, ".local", "state", "poliswag-passport")
		}
	}
	if dir, err := os.UserConfigDir(); err == nil {
		return filepath.Join(dir, "PoliswagPTCAuth")
	}
	return ""
}

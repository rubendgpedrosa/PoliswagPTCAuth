package main

import (
	"bytes"
	"encoding/json"
	"log"
	"net"
	"net/http"
	"time"
)

var discordClient = &http.Client{Timeout: 5 * time.Second}

// pingDiscord posts one message to a Discord webhook. It runs in the background:
// a slow or broken webhook must never hold up a login.
func pingDiscord(webhookURL, text string, logger *log.Logger) {
	if webhookURL == "" {
		return
	}
	go func() {
		body, _ := json.Marshal(map[string]string{"content": text})
		resp, err := discordClient.Post(webhookURL, "application/json", bytes.NewReader(body))
		if err != nil {
			logger.Printf("[discord] ping failed: %v", err)
			return
		}
		resp.Body.Close()
		if resp.StatusCode >= 300 {
			logger.Printf("[discord] ping refused: HTTP %d", resp.StatusCode)
		}
	}()
}

// captchaMessage is the text of a captcha ping. Dragonite stops waiting 60 s after
// the request, so the time left is what a person has to act.
func captchaMessage(workerAddr, screenURL string) string {
	text := "PTC captcha on " + workerAddr + ": solve it on the phone in the next 45 seconds."
	if screenURL != "" {
		text += "\nPhone screen: " + screenURL
	}
	return text
}

// hostOnly drops the port from a remote address, so the ping names the phone.
func hostOnly(remoteAddr string) string {
	if host, _, err := net.SplitHostPort(remoteAddr); err == nil {
		return host
	}
	return remoteAddr
}

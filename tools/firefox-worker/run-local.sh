#!/usr/bin/env bash
# Launch the Firefox Playwright worker on this workstation against a helper on a
# server, with SSH tunnels for the helper WebSocket and the server's SOCKS proxy.
#
# HELPER_HOST  the server (SSH host). Required.
# HELPER_ENV   the file on the server that has WORKER_TOKEN=... Or set WORKER_TOKEN.
#
# The helper's proxy list can name a proxy that only the server can reach. The
# second tunnel exposes the server's SOCKS port as local SOCKS5, and worker.js
# rewrites that proxy to it.
set -euo pipefail

HERE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
HELPER_HOST="${HELPER_HOST:?set HELPER_HOST to the server}"
HELPER_PORT="${HELPER_PORT:-5091}"
HELPER_TUNNEL_PORT="${HELPER_TUNNEL_PORT:-15091}"
PROXY_TUNNEL_PORT="${PROXY_TUNNEL_PORT:-11085}"

started=()
cleanup() {
  for pid in "${started[@]:-}"; do
    kill "$pid" 2>/dev/null || true
  done
}
trap cleanup EXIT INT TERM

if ! ss -ltn 2>/dev/null | grep -q ":${HELPER_TUNNEL_PORT} "; then
  ssh -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 \
    -L "127.0.0.1:${HELPER_TUNNEL_PORT}:${HELPER_HOST}:${HELPER_PORT}" \
    "$HELPER_HOST" &
  started+=("$!")
fi
if ! ss -ltn 2>/dev/null | grep -q ":${PROXY_TUNNEL_PORT} "; then
  ssh -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 \
    -L "127.0.0.1:${PROXY_TUNNEL_PORT}:127.0.0.1:1085" \
    "$HELPER_HOST" &
  started+=("$!")
fi
sleep 1

TOKEN="${WORKER_TOKEN:-}"
if [ -z "$TOKEN" ] && [ -n "${HELPER_ENV:-}" ]; then
  TOKEN="$(ssh "$HELPER_HOST" "sed -n 's/^WORKER_TOKEN=//p' '$HELPER_ENV' | head -1" \
    | tr -d '\r\n' | sed -E 's/^["'\'']//; s/["'\'']$//')"
fi
if [ -z "$TOKEN" ]; then
  echo "no WORKER_TOKEN; set WORKER_TOKEN, or HELPER_ENV to its file on ${HELPER_HOST}" >&2
  exit 2
fi

export WORKER_TOKEN="$TOKEN"
node "$HERE/worker.js" \
  --helper "ws://127.0.0.1:${HELPER_TUNNEL_PORT}/ws" \
  --proxy-map "${HELPER_HOST}:8889=socks5://127.0.0.1:${PROXY_TUNNEL_PORT},172.18.0.1:8889=socks5://127.0.0.1:${PROXY_TUNNEL_PORT}" \
  "$@"

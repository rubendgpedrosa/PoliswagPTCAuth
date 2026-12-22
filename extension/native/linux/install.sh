#!/usr/bin/env bash
# Registers the PoliswagPTCAuth Linux OS-input native messaging host for the
# Chrome-family browsers installed for this user. Usage:
#
#   ./install.sh <chrome-extension-id>
#
# The extension ID is shown on chrome://extensions (Developer mode) for the
# loaded unpacked extension. It is 32 lowercase letters a-p.
set -euo pipefail

HOST_NAME="com.poliswag.ptcauth.os_input"
HERE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
HOST_SCRIPT="$HERE/poliswag_os_input_host.py"

if [ "$#" -lt 1 ] || [ -z "${1:-}" ]; then
  cat >&2 <<EOF
usage: $0 <chrome-extension-id>

Find the extension ID on chrome://extensions with Developer mode on, then run:
  $0 abcdefghijklmnopabcdefghijklmnop

This does not change the system; it writes a NativeMessagingHosts manifest
under this user's browser config directories only.
EOF
  exit 2
fi

EXT_ID="$1"
if ! [[ "$EXT_ID" =~ ^[a-p]{32}$ ]]; then
  echo "not a Chrome extension ID (expected 32 letters a-p): $EXT_ID" >&2
  exit 2
fi
if [ ! -f "$HOST_SCRIPT" ]; then
  echo "native host script not found: $HOST_SCRIPT" >&2
  exit 1
fi
if ! command -v python3 >/dev/null 2>&1; then
  echo "python3 is required to run the OS-level input host" >&2
  exit 1
fi

chmod +x "$HOST_SCRIPT"

if [ ! -w /dev/uinput ]; then
  echo "warning: /dev/uinput is not writable by $USER." >&2
  echo "         Add the user to the input group and log out/in:" >&2
  echo "           sudo usermod -aG input $USER" >&2
  echo "         (until then the extension falls back to trusted input)." >&2
fi

config_home="${XDG_CONFIG_HOME:-$HOME/.config}"
BROWSER_DIRS=(
  "google-chrome"
  "google-chrome-beta"
  "google-chrome-unstable"
  "chromium"
  "microsoft-edge"
  "BraveSoftware/Brave-Browser"
)

for rel in "${BROWSER_DIRS[@]}"; do
  target_dir="$config_home/$rel/NativeMessagingHosts"
  mkdir -p "$target_dir"
  python3 - "$HOST_SCRIPT" "$HOST_NAME" "$EXT_ID" "$target_dir/$HOST_NAME.json" <<'PY'
import json
import sys

host_script, host_name, ext_id, out_path = sys.argv[1:5]
manifest = {
    "name": host_name,
    "description": "PoliswagPTCAuth Linux OS-level input prototype (uinput)",
    "path": host_script,
    "type": "stdio",
    "allowed_origins": [f"chrome-extension://{ext_id}/"],
}
with open(out_path, "w", encoding="utf-8") as handle:
    json.dump(manifest, handle, indent=2)
    handle.write("\n")
PY
  echo "installed: $target_dir/$HOST_NAME.json"
done

cat <<EOF

Registered $HOST_NAME for extension $EXT_ID.

Next steps:
  1. Reload the extension on chrome://extensions.
  2. Reload the PoliswagPTCAuth control tab.
  3. Settings -> Input -> enable "OS-level input (Linux prototype)".
  4. Check the control log for "OS input host ready".

If the host does not start, check that python3 exists, the desktop session is
running, and /dev/uinput is writable by this user. The extension falls back to
trusted input (chrome.debugger) when the host is unavailable.
EOF

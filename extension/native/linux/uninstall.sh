#!/usr/bin/env bash
# Removes the NativeMessagingHosts manifests written by install.sh for this
# user. The host script itself stays in the extension folder.
set -euo pipefail

HOST_NAME="com.poliswag.ptcauth.os_input"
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
  manifest="$config_home/$rel/NativeMessagingHosts/$HOST_NAME.json"
  if [ -f "$manifest" ]; then
    rm -f -- "$manifest"
    echo "removed: $manifest"
  fi
done

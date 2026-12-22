# Linux OS-level input native host (prototype)

This optional native-messaging host sends the login clicks and keystrokes through
Linux `/dev/uinput` instead of `chrome.debugger` input commands. The page sees real
kernel input with real screen coordinates, which removes the CDP
`pageX == screenX` input signature and works on both Wayland and X11 sessions.

It is **off by default** and opt-in per browser extension. When the host is missing,
disconnected, refuses a command, or the login window is not focused/visible, the
extension logs why and falls back to trusted input through the debugger (or the
normal page-event fallback if trusted input is off).

## What is and is not removed

- Input clicks, keys, backspace and wheel events go through `/dev/uinput`; the
  extension does not call CDP `Input.dispatch*` while the host handles a request.
- **Route timezone/locale hints and saved `reese84` localStorage still use the
  debugger.** When a route has `TZ=`/`LANG=` hints or saved Imperva storage, the extension still attaches `chrome.debugger` for
  those emulation/storage commands. If you want a completely debugger-free login,
  use a route/profile without those hints and cookie reuse, or wait for a later
  persistent-profile change.
- The login window must be the focused, active window. The extension checks both
  the Chrome window/tab state and the page's `document.hasFocus()` before sending
  input. If you switch windows or tabs mid-login, OS input is bounded to the
  focused window by the kernel; the check makes the extension skip rather than
  type into another application. It does not steal focus automatically.
- If a command fails after the host may already have injected part of it, the job
  is failed rather than replayed through CDP, so the same input cannot happen
  twice.

## Prototype limits

- Linux only, Chrome/Chromium/Edge/Brave only (Firefox/Zen can load the UI but OS
  input is disabled there).
- Single logical desktop layout. Multi-monitor layouts, negative screen
  coordinates and unusual fractional scaling are not supported; out-of-bounds
  points are refused and fall back.
- On Wayland, a window does not know its position. Clicks and scrolls use OS input only
  when the login window is full screen. If not, they use trusted input. Keys use OS input.
- Clicks and scrolls use OS input only when the page zoom is 100%.
- US keyboard layout only. Non-ASCII characters are refused by the host and fall
  back to CDP trusted input (`Input.insertText`) when trusted input is available.
- The host uses two virtual devices (`Poliswag OS Input Pointer` and
  `Poliswag OS Input Keyboard`). They are removed when the host process exits.
- Test this on a test account and compare with a manual login on the same route
  before relying on it.

## Requirements

- Linux with Python 3.
- A graphical session (`WAYLAND_DISPLAY` or `DISPLAY` set).
- Permission to write `/dev/uinput`. If `/dev/uinput` is not writable, the host
  reports the error and the extension uses trusted input.

### Give access to `/dev/uinput`

> [!CAUTION]
> Do not add your user to the `input` group for this. That group can also read
> `/dev/input/event*`. Each program that you run could then record all your keystrokes.

The udev rule below gives access only to `/dev/uinput`, and only to the user at the
screen. Each program of that user can then send input, but cannot read keystrokes.

1. Make the rule:

   ```bash
   echo 'KERNEL=="uinput", SUBSYSTEM=="misc", TAG+="uaccess", OPTIONS+="static_node=uinput"' | sudo tee /etc/udev/rules.d/60-poliswag-uinput.rules
   ```

2. Load the rule:

   ```bash
   sudo udevadm control --reload-rules && sudo udevadm trigger --name-match=uinput
   ```

3. Make sure that your user has access:

   ```bash
   test -w /dev/uinput && echo "access is OK"
   ```

To remove the access, delete `/etc/udev/rules.d/60-poliswag-uinput.rules` and restart
the computer.

## Install

1. Load the unpacked extension as usual and open its control tab.
2. Open `chrome://extensions`, turn on Developer mode and copy this extension's
   **ID** (32 lowercase letters `a-p`).
3. From the unzipped extension folder, run:

   ```bash
   ./native/linux/install.sh <extension-id>
   ```

   The installer writes a `NativeMessagingHosts/com.poliswag.ptcauth.os_input.json`
   manifest under your user browser config directories (`~/.config/google-chrome`,
   `~/.config/chromium`, Edge, Brave). It only points at
   `native/linux/poliswag_os_input_host.py` in this extension folder; it needs no
   root and does not install a system service.
4. Reload the extension on `chrome://extensions`, then reload the control tab.
5. In the control tab open **Settings → Input**, enable **OS-level input (Linux
   prototype)**, and look for this line in the log:

   ```text
   OS input host ready (v1, wayland)
   ```

   The session word is `wayland` or `x11`; `dry-run` only appears if you run the
   host manually with `--dry-run`.
6. Run a login on a test account. The first job that uses the host logs:

   ```text
   OS input active (native host; input does not use CDP)
   ```

   If you see `OS input skipped (...); falling back to trusted input via debugger`
   instead, the reason in parentheses says what was refused or unavailable.

If the extension folder moves, rerun `install.sh` with the same ID so the manifest
`path` points at the new location.

Flatpak and Snap browser builds keep their `NativeMessagingHosts` directory inside
the sandbox; this installer only writes the standard distro paths above. For those
builds, place the same JSON manifest in the browser's sandboxed config directory
and make sure the host script path is visible there.

## Test the host without touching the desktop

```bash
python3 native/linux/poliswag_os_input_host.py --dry-run
```

In that mode it validates the same framed protocol and text rules but never opens
`/dev/uinput`. The Python unit tests in `extension/test/test_os_input_host.py` use
this mode. On a real desktop the host also answers a startup `hello`; check it
with a temporary port only if you want to probe the environment without injecting
input:

```bash
python3 - <<'PY'
import json, struct, subprocess, sys
host = "native/linux/poliswag_os_input_host.py"
p = subprocess.Popen([sys.executable, host], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
head = p.stdout.read(4)
size = struct.unpack("<I", head)[0]
print(json.loads(p.stdout.read(size)))
data = json.dumps({"id": 1, "op": "shutdown"}).encode()
p.stdin.write(struct.pack("<I", len(data)) + data)
p.stdin.flush()
p.stdin.close()
p.wait(timeout=5)
PY
```

## Uninstall

```bash
./native/linux/uninstall.sh
```

This removes the native-messaging manifests for this user. Your extension and its
folder are unchanged; disable **OS-level input** in the extension settings as well.
Chrome may still list the host until the next browser restart, but the extension
will fall back as soon as the setting is off.

## Error messages

| Log message contains | Meaning / fix |
|---|---|
| `Specified native messaging host not found` | The extension ID in `install.sh` does not match, or the browser was not restarted/reloaded after installing. Rerun `install.sh` with the ID from `chrome://extensions`, reload the extension, then reload the control tab. |
| `cannot open /dev/uinput` | Do the steps in [Give access to `/dev/uinput`](#give-access-to-devuinput). |
| `no graphical session` | The browser is running without `WAYLAND_DISPLAY` or `DISPLAY`; use a desktop session. |
| `handshake timeout` | The host started but did not answer; run the host manually (above) to see its stderr. |
| `OS input skipped (login window is not focused)` | Keep the login window active while a job runs, or leave trusted input enabled as the fallback. |
| `OS input skipped (character is not printable US-layout ASCII)` | Non-ASCII input falls back to CDP trusted input when enabled. |

## Privacy and security

The host receives only the fixed operations `tap`, `move`, `scroll`, `type`,
`backspace`, `ping`, and `shutdown` over Chrome native messaging. It does not read
files, the clipboard, environment secrets or shell commands, and it never logs
typed text. It runs as the logged-in user, has no network code, and exits when
Chrome closes the native-messaging port. The Chrome manifest allows only the
explicit extension ID you pass to `install.sh`.

Because the host injects at the desktop input layer, only enable it while the
login window is the active window. The extension refuses input when the login
window is not focused, but the desktop-level device is still a shared resource
while the host is connected.

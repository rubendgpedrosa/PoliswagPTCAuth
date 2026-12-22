# PoliswagPTCAuth

PoliswagPTCAuth logs in to Pokémon Trainer Club (PTC) for Dragonite. It does each
login in a real browser that you control. PTC sees a normal browser, so its bot
check does not block the login. It blocks server-side login tools.

Ask questions and report problems on our Discord server: <https://discord.gg/T7GwuwB8U>.

## How it works

PoliswagPTCAuth has two parts:

1. **The helper.** This is a small Docker container that runs next to Dragonite.
   Dragonite asks the helper for PTC logins.
2. **A worker.** The worker does the login. You can use one type of worker or both:
   - the **browser extension**, in a browser on a PC
   - the **Android app**, on a phone or an Android box

```text
Dragonite  ->  helper (Docker, port 5090)  <-  worker: browser extension and/or Android app
```

1. Dragonite asks the helper for a login code.
2. The helper sends the job to a connected worker.
3. The worker logs in to PTC and sends the code back.

## What you need

- A server with Docker. Usually this is the server that runs Dragonite.
- For the worker, one of these:
  - a PC with Chrome, Edge, Brave or a different Chromium browser
  - a phone or a box with Android 8.0 or newer
- The extension zip, the Android APK, or both. Get them from the **Releases** page.

## Setup

### 1. Start the helper

1. Make a password for your workers. Run this command and keep the result:

   ```bash
   openssl rand -hex 32
   ```

   This value is your `WORKER_TOKEN`.

2. Start the helper. Put your `WORKER_TOKEN` in place of the dots:

   ```bash
   docker run -d --name poliswag-passport --restart unless-stopped \
     -e WORKER_TOKEN=... \
     -v passport-data:/data -p 5090:5090 \
     ghcr.io/rubendgpedrosa/poliswagptcauth:latest
   ```

If you use Docker Compose, use
[`deploy/docker-compose.example.yml`](deploy/docker-compose.example.yml) instead.

### 2. Connect Dragonite to the helper

1. Add this to the Dragonite config:

   ```toml
   [auth.ptc]
   remote_auth_url = "http://poliswag-passport:5090/api/v1/login-code"
   ```

2. Restart Dragonite.

This address is correct when Dragonite and the helper are on the same Docker
network. If they are not, use the server's IP address in place of
`poliswag-passport`.

#### Several logins at the same time

Dragonite controls how many logins it sends and how fast. The worker does the
logins that it gets, up to its own limit. You do not need proxies in Dragonite. The
proxies are in the worker.

```toml
[auth.ptc]
token_init_concurrency = 5        # logins Dragonite sends at the same time
token_init_interval_seconds = 30  # time between logins, for each Dragonite thread
```

In the Android app, set **Logins at once, in total** to the same number as
`token_init_concurrency`.

Do the logins still come one at a time? Look at the helper's log:

```bash
docker logs poliswag-passport
```

Each new login shows as a `login-code request` line. If these lines come some
seconds apart, Dragonite sends the logins one at a time.

### 3. Connect a worker

> [!WARNING]
> Logins contain PTC passwords. A `ws://` address does not encrypt them. Use a
> `ws://` address only on your own network or through a VPN such as Tailscale. Do
> not open port `5090` to the internet. Without a VPN, put a reverse proxy with
> HTTPS in front of the helper and use a `wss://` address.

Each worker needs these two values:

- **Helper address:** `ws://<server-ip>:5090/ws`, for example
  `ws://192.168.1.10:5090/ws`.
- **Worker token:** your `WORKER_TOKEN` from step 1.

#### Option A: browser extension

1. Download `poliswag-passport-extension.zip` from the release.
2. Unzip the file.
3. Open `chrome://extensions`.
4. Turn on **Developer mode** (top right).
5. Click **Load unpacked**.
6. Select the unzipped `extension` folder.
   The **PoliswagPTCAuth** control tab opens. If it does not open, click the
   extension's toolbar icon.
7. In the **Helper** panel, type the helper address and the worker token.
8. Click **Save**.

The control tab shows **connected**. Keep the control tab open.

Each login opens in its own **private (incognito) window**. The window closes before
the next login starts. So every login starts with a clean profile: no cookies,
storage or cache from earlier logins. Allow the extension in incognito first
(`chrome://extensions` → **Details** → **Allow in Incognito**; in Firefox:
**…** → **Allow in Private Windows**). Without that permission, the extension
clears the PTC site's data in the normal profile before each login instead. The
extension runs one login at a time. For parallel logins, use the Android app.

In **Settings → Input** the extension has seven options:

- **Trusted input** (Chrome, Edge, Brave; on by default): sends clicks and keystrokes through
  `chrome.debugger` so the page sees trusted, human-timed input. The browser shows a
  debugging infobar while a login runs. It never enables the CDP `Runtime`/`Console`
  domains, which modern bot checks probe for. Without it, page-event input is synthetic.
- **OS-level input (Linux prototype, off by default)**: sends clicks and keystrokes
  through an optional native-messaging host using `/dev/uinput`, so input has real
  screen coordinates and no CDP input commands. It needs Python 3, a graphical
  session, `/dev/uinput` write access and a one-time install step; see
  [`extension/native/linux/README.md`](extension/native/linux/README.md). The login
  window must stay focused. If the host is missing, unavailable or refuses an
  input, the extension logs why and falls back to trusted input when it is on.
  Route timezone/locale hints and saved `reese84` storage still use the debugger
  when needed. This option is disabled in Firefox/Zen.
- **Manual login**: opens the login window for a person to type the credentials.
  Recommended for Firefox/Zen, which cannot send trusted input, or when comparing a
  human login with an automated one.
- **Visible login window:** Chrome clamps timers to about one second in a hidden,
  occluded or minimized window, which turns the human-like typing pauses into
  seconds each and lets the helper timeout cancel the login. Before typing, the
  extension brings the login window forward and waits up to 8 seconds for the page
  to be visible and its timers to run normally. A visible but merely unfocused
  window is accepted for trusted input; only OS-level input requires focus. If the
  page stays hidden or occluded, the job fails with a clear "login page is hidden
  or occluded" error. For unattended Chrome, launch it with
  `--disable-background-timer-throttling --disable-backgrounding-occluded-windows
  --disable-renderer-backgrounding --disable-features=CalculateNativeWinOcclusion`.
- **Persistent profile (normal window, off by default)**: opens logins in the normal,
  non-incognito browser profile instead of a private window. PTC cookies are cleared
  before and after each login and Imperva state still travels per route, but page
  storage, cache and the shared browser profile persist, so accounts can be linked by
  the shared profile. Use for a single account only.
- **Reuse bot-check cookies** (on by default): after a successful login, keeps Imperva's
  bot-check cookies (`visid_incap_*`, `incap_ses_*`, `nlbi_*`, `reese84`, `___utmvc`,
  `x-d-token`) and the page's `localStorage["reese84"]` sensor token for that route, and
  restores them on the next login through the same route. The storage token is written
  before page scripts run via the debugger (Chrome/Edge/Brave). PTC session cookies and
  account data are never kept.
- **Activate Imperva resource (experimental, off by default)**: on an Error 15 page
  that references `/_Incapsula_Resource`, asks the page to load that same-origin script
  once before the single Error 15 reload. The page must reference the resource; the
  worker never invents a URL or loads another host. Leave it off unless a live PTC test
  confirms the resource is served.
- **Warm bot-check cookies in the background (off by default)**: while no login is
  running, opens a private background window through the next non-rotating route and
  loads the login site to pre-fill the per-route Imperva cookie and `reese84` storage
  jar. It uses proxy traffic while Dragonite is idle, needs the extension allowed in
  incognito, cancels immediately when a login arrives, and rests a route for 5 minutes
  after a failed warm.

The extension logs a **browser check** line at start, compares the HTTP User-Agent
and Client Hints headers against the page's JavaScript fingerprint, compares page
values with a Web Worker (navigator, locale, timezone), checks `Accept-Language`
against `navigator.language`, checks window/screen geometry and route timezone/locale
hints, and logs whether OS input or trusted input was used and whether either fell
back to page events. Failed jobs write a
sanitized page summary (title, visible-text slice, field flags; never field values).
When an Imperva block page carries an `edet=` code, the log names it (for example
Error 15 general bot protection, 16 permanent IP block, 17 rate limited, 12 captcha).

**Firefox and Zen.** The extension also works in Firefox and Zen, with two limits:

- The browser removes the extension each time it restarts.
- The browser accepts only a `wss://` helper address. See
  [Use it away from home](#use-it-away-from-home-tailscale).

To load the extension in Firefox or Zen:

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on**.
3. Select `manifest.json` in the unzipped `extension` folder.

#### Option B: Android app

1. Install `poliswag-passport-android.apk` from the release.
2. Open the app.
3. Type the helper address and the worker token.
4. Tap **Start**.

The app shows **Connected**. The app continues to work in the background. It starts
again after a reboot. For captchas, proxies and more, read
[`android/README.md`](android/README.md).

### 4. Done

When a worker shows connected, Dragonite's PTC logins go through that worker.

You can connect more than one worker: more control tabs, more phones. The helper
divides the logins between them.

## Keep these running

- The helper container. It restarts automatically.
- One worker or more: the extension's **control tab**, or the Android app.

Each control tab is a different worker. Do not duplicate a control tab. A copy has
the same identity as the original, and one of the two stops with "connection
replaced". If this occurs, close the copy.

## Captchas

Sometimes PTC shows a captcha. A person must solve it.

- The extension moves the login tab to the front.
- The Android app shows a notification.

Solve the captcha. The login then continues.

## Troubleshooting

### The worker shows disconnected

Do these checks in this sequence:

1. Make sure that the helper runs. `docker ps` must show `poliswag-passport`.
2. Make sure that the helper address is correct. It must use the server's IP
   address, not `127.0.0.1`.
3. Make sure that the worker token is the same as the helper's `WORKER_TOKEN`.
4. Make sure that the worker's device can reach port `5090` on the server. Check
   the firewall.

The control tab and the Android app show the most likely cause.

### Dragonite cannot connect

1. Make sure that `remote_auth_url` has the helper's address.
2. Make sure that Dragonite can reach port `5090`. Run this command on the
   Dragonite machine:

   ```bash
   curl http://<server-ip>:5090/health
   ```

   The result must show `"status":"OK"`. It also shows the number of connected
   workers.

### The extension does not fill in the login page

1. Keep the control tab open.
2. Make sure that the extension has access to `access.pokemon.com`.

### Logins time out

When no worker is connected, a login waits for a worker for 70 seconds. Then it
stops. Make sure that a worker is connected.

### An account has a wrong password

When PTC refuses a username and password, the helper keeps a record of that pair.
After that, the helper answers `INVALID` for that pair at once and does not log in.
Dragonite can send that account again, but no login occurs. The record stays until
the helper restarts.

1. Correct the password in Dragonite. The helper logs in with a new password.

## Use it away from home (Tailscale)

The worker and the helper can be on different networks. The easy method is a
private VPN such as [Tailscale](https://tailscale.com). WireGuard and ZeroTier
also work.

1. Install Tailscale on the server that runs the helper.
2. Install Tailscale on the phone or PC that runs the worker.
3. Sign in to the same account on the two devices.
4. In the worker, use the server's Tailscale address as the helper address.
   Example: `ws://100.101.102.103:5090/ws`. The Tailscale app shows the
   `100.x.y.z` address of each device.

The worker can now connect from all locations: home Wi-Fi, mobile data, a different
house. Tailscale encrypts the connection. Thus a `ws://` address is safe, and you do
not open a port to the internet.

This is useful with the Android app. Keep the phone with you. When PTC shows a
captcha, you get a notification and you can solve it immediately. The logins go
through the phone's own connection (for example mobile data), not through your home
network.

Firefox and Zen need a `wss://` address for all addresses other than `127.0.0.1`.
To get one with Tailscale:

1. On the server, run this command:

   ```bash
   tailscale serve --bg 5090
   ```

2. In the extension, use `wss://<server-name>.<your-tailnet>.ts.net/ws`.

## When PTC blocks your connection

Sometimes PTC's bot check blocks a full internet connection. Then:

- The login page shows an error (often "Error 15") in place of the login form.
- All logins from that connection fail, with all workers.

To correct this:

- **Android app:** Put the phone on a different connection. Mobile data usually
  works. Or add proxies in the app. See
  [`android/README.md`](android/README.md#proxies-optional).
- **Browser extension:** Give the helper a proxy list (see
  [Proxies for the browser extension](#proxies-for-the-browser-extension)). Or use
  a browser on a connection that PTC accepts.

The job log names the Imperva error code when the block page carries one (`edet=`).
Error 16 means the IP is permanently blocked and Error 17 means rate-limited; rest
that route. Shared, VPN and datacenter IPs are blocked more often than residential
or mobile connections. Error 15 is sometimes Imperva's JS-check interstitial rather
than a final refusal: the extension reloads the tab once after the challenge script
runs, and only fails the route if the reloaded page is still blocked.

## Proxies for the browser extension

The extension gets its proxies only from the helper. Without a list from the
helper, the extension uses the browser's own connection.

1. Write the proxies in a text file, one proxy on each line. The forms are the same
   as in the Android app's **Proxies** box. A `LOCAL` line is the browser's own
   connection. Write `ROTATING` before a proxy that changes its IP address
   automatically.
2. Give the file to the helper with the `PROXIES_FILE` setting (see
   [Settings](#settings)). In Docker, mount the file into the container.

The helper sends the list to the extension when the extension connects, and again
when the file changes. Each login uses the next proxy on the list. Only the PTC
login site goes through the proxy. The rest of the browser keeps its own connection.

| Browser | Logins with proxies |
|---|---|
| Firefox, Zen | Each login tab gets its own proxy. Logins run one at a time, like Chrome, so every login starts with a clean profile. |
| Chrome, Edge, Brave | One proxy setting for the full browser. Thus the extension does one login at a time, each on the next proxy. |

A proxy whose page fails to load rests for 10 minutes before it is tried again;
when every route is resting, a login fails at once with a clear error instead of
waiting for the helper's timeout. A job also has a local watchdog, so a lost helper
connection cannot leave a login tab open or block the next login.

In Chrome/Edge/Brave, while a proxied login uses a non-rotating proxy, the extension
also asks `ipwho.is` (falling back to `ipinfo.io`) through that proxy for its exit IP
and timezone, and applies the timezone to the login tab. The lookup hosts are routed
by the same PAC rule only while a proxied login runs; grant the extension's new host
permissions if the browser asks. Firefox/Zen use the proxy line's `TZ=`/`LANG=`
hints instead. A rotating proxy skips the exit lookup because its IP changes per
request.

While a proxied login runs, the extension temporarily sets the browser's WebRTC IP
handling policy to `disable_non_proxied_udp` and restores the previous value when
the job ends, so WebRTC cannot reveal the real IP. Two challenges on the same route
within 10 minutes rest that route for 2 minutes.

Timezone and locale hints from the proxy line are applied through CDP. Some values
(especially locale) do not reach Web Workers, so a hint that does not match the page
is reported by the browser check; prefer proxy lines whose `TZ=`/`LANG=` match the
exit IP. The WebRTC guard prevents real-IP leaks but changes the browser setting for
the duration of a proxied login; if a route is challenged, compare a manual login on
the same route.

- A SOCKS5 proxy with a username and a password does not work. Use an HTTP proxy,
  or a SOCKS5 proxy that accepts your IP address.
- In Chrome, the logins that wait for their turn count against the helper's time
  limit (70 seconds by default). Keep Dragonite's `token_init_concurrency` low.
- If the login page does not load through a proxy, that login fails in some
  seconds.
- If the extension cannot set the proxy, that login fails. The extension never
  connects without the proxy. Example: a different extension controls the proxy
  setting.
- A proxy line can carry optional geo hints for the login tab, for example
  `host:port TZ=Europe/London LANG=en-GB`. On Chrome/Edge/Brave the extension uses
  CDP emulation to set the page timezone/locale and `Accept-Language` accordingly.
  The Android app accepts the hints in its proxy list but does not emulate them.

---

## Optional: run the helper without Docker

The helper is also available as one program (a Go binary) on the Releases page.
With it, all parts can run on your browser PC. You do not need Docker or a token.
The extension on the same PC connects automatically.

```text
Dragonite  ->  helper program on your PC (port 5090)  <-  extension in your browser
```

1. Download the archive for your system.
2. Extract the archive.
3. Open a terminal in that folder.
4. Start the helper:

   ```bash
   ./poliswag-passport chrome          # Windows: .\poliswag-passport.exe chrome
   ```

   For Firefox or Zen, use `./poliswag-passport firefox`. This command also makes
   the local certificate that these browsers need.

   Keep the terminal open. To stop the helper, push `Ctrl+C`.

5. Install the extension. Use the procedure in
   [Option A](#option-a-browser-extension). Do not fill in the **Helper** panel. The
   control tab finds the helper on this PC and shows **connected**.
6. Find the address of this PC:

   ```bash
   ./poliswag-passport doctor
   ```

7. Add this to the Dragonite config:

   ```toml
   [auth.ptc]
   remote_auth_url = "http://<this-pc-ip>:5090/api/v1/login-code"
   ```

Dragonite must reach this PC on port `5090`. Use one of these two methods:

- **Open the port to the Dragonite machine only.** On Linux, when Dragonite is at
  `192.168.1.50`:

  ```bash
  sudo ufw allow from 192.168.1.50 to any port 5090 proto tcp
  ```

- **Use an SSH tunnel.** This needs no firewall change. Run this command on the
  browser PC:

  ```bash
  ssh -N -R 127.0.0.1:5090:127.0.0.1:5090 <user>@192.168.1.50
  ```

  Then use `http://127.0.0.1:5090/api/v1/login-code` in Dragonite.

### Firefox or Zen shows disconnected, but the helper runs

1. Stop the helper.
2. Run `./poliswag-passport cert`.
3. Start the helper again.
4. Reload the control tab.

The `cert` command makes a local certificate and tries to make Firefox trust it. If
this fails, the command shows the path of the certificate. Then import the
certificate manually.

### Workers on other devices

The program can also connect the Android app, or an extension on a different PC:

1. Set `WORKER_TOKEN` before you start the program.
2. Run `./poliswag-passport doctor`. It shows the addresses for the workers.

## Settings

The settings are environment variables. `./poliswag-passport env` shows the current
values.

| Setting | Default | What it does |
|---|---|---|
| `WORKER_TOKEN` | not set | The password for workers on other machines. Necessary in Docker. |
| `AUTH_SECRET` | not set | An optional password for Dragonite. When you set it, each login request must have it in an `x-auth-secret` header. |
| `HOST` | `0.0.0.0` | The network address that the helper listens on. |
| `PORT` | `5090` | The port that the helper listens on. |
| `JOB_TIMEOUT_MS` | `70000` | The maximum time for a login (70 seconds). Dragonite stops a login after 60 seconds, so a longer limit has no effect. After this time, the helper stops the login. |
| `LOCAL_WORKERS` | `true` (`false` in Docker) | Lets the extension on the helper's own PC connect without the token. |
| `UPDATE_CHECK` | `true` | One time each day, the helper gets the newest version from this project's GitHub releases. When it is newer, the helper writes it in the log and tells the app and the extension. They then show an "update available" notice. Set `false` to stop the check. |
| `PROXIES_FILE` | not set | A file with the proxy list for the workers, one proxy per line. A `LOCAL` line is the worker's own connection. The helper sends the list to each worker when it connects, and again within 30 seconds after the file changes. The workers then use this list in place of their own. |
| `DISCORD_WEBHOOK_URL` | not set | A Discord webhook. The helper sends one message to it for each captcha, with the address of the phone. |
| `CAPTCHA_SCREEN_URL` | not set | A link to put in the captcha message, for example a page that shows the phone screen. |
| `TLS_KEY`, `TLS_CERT`, `WSS_PORT` | made by `cert` | Your own certificate for secure connections, and its port (`5443`). |

> [!CAUTION]
> Set `LOCAL_WORKERS=false` if a program on the helper's machine sends outside
> connections to the helper: a reverse proxy, `socat`, or an SSH tunnel to this
> port. If you do not, the helper sees these connections as local, and they connect
> without the token.

## Security notes

- Only workers can connect to the helper:
  - the extension on the helper's own PC (binary only)
  - a device that gives the `WORKER_TOKEN`

  The helper always refuses ordinary websites.
- The helper refuses requests from a web browser. Thus websites that you visit
  cannot send login jobs. Job URLs must start with `https://access.pokemon.com/`.
- Without `AUTH_SECRET`, all devices that can reach port `5090` can get PTC logins
  from the helper. Keep the port on a private network.

### Leak self-check

The helper exposes a read-only diagnostic endpoint at `/api/v1/echo`. It returns the
caller's address and the browser headers it sent (never cookies or tokens). Open
[`tools/leak_check.html`](tools/leak_check.html) in the worker browser, keep the
default echo URL (change it to your helper's address/port), and click **Run check**.
It reports User-Agent/Client Hints mismatches, visibility/focus/webdriver signs,
WebRTC candidates, and whether an ICE candidate exposes an IP different from the
echo endpoint. If the helper is on your local network, `/api/v1/echo` sees a
private/loopback address; use a helper URL reachable through your public egress
(for example a reverse proxy) when you want to compare public IPs.

## Contribute

To build PoliswagPTCAuth from source, read [`CONTRIBUTING.md`](CONTRIBUTING.md).

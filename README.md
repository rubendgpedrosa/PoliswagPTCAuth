# PoliswagPTCAuth

PoliswagPTCAuth logs in to Pokémon Trainer Club (PTC) for Dragonite. It does each
login in a real browser that you control. PTC sees a normal browser, so its bot
check does not block the login. It blocks server-side login tools.

Ask questions and report problems on our Discord server: <https://discord.gg/T7GwuwB8U>.

## How it works

PoliswagPTCAuth has two parts:

1. **The helper.** This is a small Docker container that runs next to Dragonite.
   Dragonite asks the helper for PTC logins.
2. **A worker.** The worker does the login. There are two types:
   - the **browser extension**, in Chrome on a PC. **We recommend this worker.**
   - the **Android app**, on a phone or an Android box

```text
Dragonite  ->  helper (Docker, port 5090)  <-  worker: browser extension and/or Android app
```

1. Dragonite asks the helper for a login code.
2. The helper sends the job to a connected worker.
3. The worker logs in to PTC and sends the code back.

## What you need

- A server with Docker. Usually this is the server that runs Dragonite.
- A PC with Chrome that stays on. Edge and Brave also work.
- The file `poliswag-passport-extension.zip` from the
  [Releases page](https://github.com/rubendgpedrosa/PoliswagPTCAuth/releases/latest).

To use a phone in place of a PC, read [Option B](#option-b-android-app).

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
     -e JOB_TIMEOUT_MS=115000 \
     -v passport-data:/data -p 5090:5090 \
     ghcr.io/rubendgpedrosa/poliswagptcauth:latest
   ```

If you use Docker Compose, use
[`deploy/docker-compose.example.yml`](deploy/docker-compose.example.yml) instead.

### 2. Connect Dragonite to the helper

1. Add this to the Dragonite config. Put your server's IP address in place of
   `<server-ip>`:

   ```toml
   [auth.ptc]
   remote_auth_url = "http://<server-ip>:5090/api/v1/login-code"
   remote_auth_timeout_seconds = 120
   ```

2. Restart Dragonite.

To find the IP address, run `hostname -I` on the server. Use the first address. If
Dragonite and the helper are in the same Docker Compose file, you can use
`poliswag-passport` in place of the IP address.

`remote_auth_timeout_seconds` is the time that Dragonite waits for a login. The default
is 60 seconds. A captcha appears after approximately 20 seconds, so 120 seconds gives a
person more time to solve it.

The helper has its own limit, `JOB_TIMEOUT_MS`. Keep it some seconds below the Dragonite
limit. If you change only one of the two limits, the shorter limit stops the login.

### 3. Connect a worker

> [!WARNING]
> Logins contain PTC passwords. A `ws://` address does not encrypt them. Use a
> `ws://` address only on your own network or through a VPN such as Tailscale. Do
> not open port `5090` to the internet. Without a VPN, put a reverse proxy with
> HTTPS in front of the helper and use a `wss://` address.

Each worker needs these two values:

- **Helper address:** `ws://<server-ip>:5090/ws`, for example
  `ws://192.168.1.10:5090/ws`. Use the same IP address as in step 2.
- **Worker token:** your `WORKER_TOKEN` from step 1.

#### Option A: Chrome extension (recommended)

Install the extension:

1. Unzip `poliswag-passport-extension.zip` into a folder that you keep. Chrome uses
   this folder each time it starts.
2. In Chrome, open `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked**.
5. Select the unzipped `extension` folder.
6. On the **PoliswagPTCAuth** card, click **Details**.
7. Turn on **Allow in Incognito**. Each login then starts in a clean private window.

Connect the extension to the helper:

1. Click the PoliswagPTCAuth icon in the Chrome toolbar. If you do not see it, click
   the puzzle icon first. The control tab opens.
2. If the control tab shows **Grant permissions**, click it.
3. Click **Settings**.
4. In **Helper URL**, type the helper address.
5. In **Worker token**, type your `WORKER_TOKEN`.
6. Click **Save**.

The top of the control tab shows **connected**. You do not have to change the other
settings.

What you see when it works:

- Keep the control tab open. Do not let the PC go to sleep.
- For each login, a private window opens, and it closes when the login is complete.
  Do not close or minimize this window.
- Chrome shows a bar that says that the extension started debugging this browser.
  This is normal. Do not click **Cancel** on this bar.
- The extension does one login at a time.

[`docs/advanced.md`](docs/advanced.md) explains each option in **Settings → Input**.

**Firefox and Zen.** The extension also works in Firefox and Zen, with two limits:

- The browser removes the extension each time it restarts.
- The browser accepts only a `wss://` helper address. See
  [Use it away from home](#use-it-away-from-home-tailscale).

To load the extension in Firefox or Zen:

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on**.
3. Select `manifest.json` in the unzipped `extension` folder.

#### Option B: Android app

1. Install `poliswag-passport-android.apk` from the Releases page.
2. Open the app.
3. Tap the **Settings** icon.
4. Tap **Helper address**, type the helper address and tap **Save**.
5. Tap **Worker token**, type your `WORKER_TOKEN` and tap **Save**.
6. Go back to the first screen.
7. Tap **Start**.

The app shows **Connected**. The app continues to work in the background. It starts
again after a reboot. For the phone's permissions, captchas and proxies, read
[`android/README.md`](android/README.md).

### 4. Done

When a worker shows connected, Dragonite's PTC logins go through that worker.

You can connect more than one worker: more control tabs, more phones. The helper
divides the logins between them.

## Several logins at the same time

Dragonite controls how many logins it sends and how fast. The worker does the
logins that it gets, up to its own limit.

Dragonite starts one login on each proxy in its own proxy list. It then waits
`login_delay` seconds before the next login on that proxy. Without proxies, Dragonite
starts only one login for each `login_delay`.

To get several logins at the same time:

1. Add proxies to Dragonite's proxy list. Use one proxy for each connection that your
   workers use.
2. Set these values in Dragonite's configuration:

```toml
[auth.ptc]
login_delay = 120                 # seconds between two logins on the same proxy
token_init_concurrency = 5        # logins Dragonite sends at the same time
token_init_interval_seconds = 30  # time between logins, for each Dragonite thread
```

The worker opens the login page through its own proxies, not through Dragonite's. If
Dragonite has more proxies than the workers have connections, each connection gets
logins more often than `login_delay`.

- **Browser extension:** it does one login at a time. Set `token_init_concurrency` to
  the number of control tabs that you use, for example `1`.
- **Android app:** set **Logins at once** to the same number as
  `token_init_concurrency`.

Do the logins still come one at a time? Look at the helper's log:

```bash
docker logs poliswag-passport
```

Each new login shows as a `login-code request` line. If these lines come some
seconds apart, Dragonite sends the logins one at a time. Make sure that Dragonite's
proxy list has more than one proxy.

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

Solve the captcha. The login then continues. With the limits from
[step 2](#2-connect-dragonite-to-the-helper), you have approximately 90 seconds. With
the default limits, you have approximately 40 seconds.

## Update

The control tab and the Android app show a notice when a new version is available.

To update the helper:

1. Download the new version:

   ```bash
   docker pull ghcr.io/rubendgpedrosa/poliswagptcauth:latest
   ```

2. Remove the old container. Your data stays in the `passport-data` volume:

   ```bash
   docker rm -f poliswag-passport
   ```

3. Run the `docker run` command from [Start the helper](#1-start-the-helper) again.
   Use the same `WORKER_TOKEN`.

To update the Chrome extension:

1. Download the new `poliswag-passport-extension.zip`.
2. Unzip it into the same folder as before, and replace the files. Chrome keeps your
   settings only if the folder is the same.
3. Open `chrome://extensions`.
4. Click the reload icon on the **PoliswagPTCAuth** card.
5. Click the PoliswagPTCAuth icon in the toolbar to open the control tab.

To update the Android app, install the new APK on top of the old app. Your settings
stay.

If your app is older than version 1.10.1, Android refuses the new APK. Do this one time:

1. Write down the helper address, the worker token and the proxies from **Settings**.
2. Uninstall the old app. This deletes your settings.
3. Install the new APK.
4. Type your settings again and tap **Start**.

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
2. If the control tab shows **Grant permissions**, click it.
3. If the log says "login page is hidden or occluded", put the login window where no
   other window covers it. Do not minimize it.

### Logins time out

1. Make sure that a worker is connected. Without a worker, each login waits until the
   time limit and then stops.
2. If the logins stop during a captcha, increase the two time limits. See
   [step 2](#2-connect-dragonite-to-the-helper).

### PTC refuses a login

- **The login page says that the password is incorrect.** The account is the cause. The
  helper keeps a record of that username and password. It then answers `INVALID` and
  does not try them again until it restarts.
- **The login page says that PTC is unable to log you in to this account.** PTC banned the
  account. The helper answers `BANNED` and does not try that username and password again
  until it restarts.
- **The log shows "refused by PTC after the login was sent (HTTP 403)".** The account,
  the connection or the saved cookies can be the cause. Each refusal makes the proxy
  rest. After 2 refusals in a row, the helper answers `INVALID` and does not try that
  username and password again until it restarts. The helper's log then shows "PTC refused
  this account 2 times in a row".
- **The login page says "An unexpected error occurred. Please contact Customer
  Support."** This is the page that PTC shows with the HTTP 403.

To find the cause of a 403, compare the `result` lines in the helper's log. The `route=`
value shows the connection of each login. `direct` is the worker's own connection.

- If other accounts log in on the same route, the connection is probably good.
- If the same account logs in on a different route, the account is good.
- If an account gets a 403 on two routes that work for other accounts, the account is
  probably the cause.

If the account is the cause:

1. Log in to that account by hand to make sure that the password is correct.
2. Correct the password in Dragonite, or disable the account in Dragonite.

Dragonite stops the use of an account after the answer `INVALID` or `BANNED`. To try the
account again:

1. Restart the helper. This step is not necessary if you changed the password.
2. Set `invalid` and `auth_banned` to `0` for the account in Dragonite's database.
3. Reload the accounts in Dragonite.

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

- **Browser extension:** Give the helper a proxy list (see
  [Proxies for the browser extension](#proxies-for-the-browser-extension)). Or use
  a PC on a connection that PTC accepts.
- **Android app:** Put the phone on a different connection. Mobile data usually
  works. Or add proxies in the app. See
  [`android/README.md`](android/README.md#proxies-optional).

PTC blocks shared, VPN and datacenter addresses more often than home or mobile
connections. [`docs/advanced.md`](docs/advanced.md#error-codes) explains the error
codes.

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
when the file changes. Each login uses the next proxy on the list. All
`pokemon.com` sites, the page that PTC opens after a good login
(`www.pokemongolive.com`) and the hCaptcha page go through the proxy. The rest of the
browser keeps its own connection.
In Chrome, Edge and Brave the proxy setting applies to all tabs, because these
browsers have one proxy setting for the whole browser.

If the file has no usable line, the helper sends nothing and keeps the last good
list. Thus a file that is empty for a moment does not put a login on the browser's own
connection. If there was never a good list, each login fails at once with an error.
To use the browser's own connection, write a `LOCAL` line.

| Browser | Logins with proxies |
|---|---|
| Firefox, Zen | Each login tab gets its own proxy. Logins run one at a time, like Chrome, so every login starts with a clean profile. |
| Chrome, Edge, Brave | One proxy setting for the full browser. Thus the extension does one login at a time, each on the next proxy. |

**When a proxy rests.** A proxy gets no logins for 10 minutes in these cases:

- The login page does not load through it.
- PTC or its bot check refuses the login.

A proxy with `ROTATING` before it does not rest. When all proxies rest, each new login
fails immediately with a clear error.

In Chrome/Edge/Brave, while a proxied login uses a non-rotating proxy, the extension
also asks `ipwho.is` (falling back to `ipinfo.io`) through that proxy for its exit IP
and timezone, and applies the timezone (and a default locale when the exit country is
known) to the login tab. The lookup hosts are routed
by the same PAC rule only while a proxied login runs; grant the extension's host
permissions if the browser asks. Firefox/Zen use the proxy line's `TZ=`/`LANG=`
hints instead. A rotating proxy skips the exit lookup because its IP changes per
request.

Also know this:

- A SOCKS5 proxy with a username and a password does not work. Use an HTTP proxy,
  or a SOCKS5 proxy that accepts your IP address.
- In Firefox, a proxy with a password needs Firefox 126 or later.
- Use each `host:port` with one user only. A browser can keep the first user of an
  address and send it for the other users too. Thus the extension uses only the first
  line, and it writes an error in the log for each other line. If you change the user
  of an address, restart the browser.
- In Chrome, the logins that wait for their turn count against the helper's time
  limit (70 seconds by default). Keep Dragonite's `token_init_concurrency` low.
- If the login page does not load through a proxy, that login fails in some
  seconds.
- If the extension cannot set the proxy, that login fails. The extension never
  connects without the proxy. Example: a different extension controls the proxy
  setting.
- To give the login page the timezone and language of the proxy, add them to the line.
  Example: `host:port TZ=Europe/London LANG=en-GB`. This works in Chrome, Edge,
  Brave and the Android app, and a hint takes priority over the lookup.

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
   [Option A](#option-a-chrome-extension-recommended). Do not fill in the **Helper** panel. The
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
| `JOB_TIMEOUT_MS` | `70000` | The maximum time for a login, in milliseconds (70 seconds). After this time, the helper stops the login. Keep it some seconds below `remote_auth_timeout_seconds` in Dragonite. Example: `115000` for 120 seconds. |
| `LOCAL_WORKERS` | `true` (`false` in Docker) | Lets the extension on the helper's own PC connect without the token. |
| `UPDATE_CHECK` | `true` | One time each day, the helper gets the newest version from this project's GitHub releases. When it is newer, the helper writes it in the log and tells the app and the extension. They then show an "update available" notice. Set `false` to stop the check. |
| `PROXIES_FILE` | not set | A file with the proxy list for the workers, one proxy per line. An empty line and a line that starts with `#` are not proxies. A `LOCAL` line is the worker's own connection. The helper sends the list to each worker when it connects, and again within 30 seconds after the file changes. The workers then use this list in place of their own. The helper never sends a list without a usable line, and it keeps the last good list. If there was never a good list, each login fails at once with `ERROR`. |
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

## More information

- [`android/README.md`](android/README.md): the Android app
- [`docs/advanced.md`](docs/advanced.md): all extension options, error codes and
  technical checks

## Contribute

To build PoliswagPTCAuth from source, read [`CONTRIBUTING.md`](CONTRIBUTING.md).

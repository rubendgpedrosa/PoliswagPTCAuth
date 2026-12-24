# PoliswagPTCAuth: Android app

This app makes an Android phone or box into a **worker** for PoliswagPTCAuth.

> [!NOTE]
> We recommend the Chrome extension for most users. See the
> [main README](../README.md#option-a-chrome-extension-recommended). Use this app when
> you have no PC that stays on, or when you want logins through mobile data.

1. The helper sends PTC logins to the app.
2. The app does each login in a built-in browser.
3. The app sends the login code back to the helper.

The app works in the background. Thus it can share a device with a different app,
for example a scanner device that runs the game.

## What you need

- A device with Android 8.0 or newer.
- A helper that runs with `WORKER_TOKEN` set. See the
  [main README](../README.md#setup).
- The APK from the project's **Releases** page.

## Setup

> [!WARNING]
> Logins contain PTC passwords. Use a `ws://` address only on your own network or
> through a VPN such as Tailscale. In other cases, put the helper behind HTTPS and
> use a `wss://` address.

1. Install the APK.
2. Open **PoliswagPTCAuth**.
3. When the app asks, allow notifications.
4. Tap the **Settings** icon.
5. Tap **Helper address**, type the helper's address and tap **Save**. Example:
   `ws://192.168.1.10:5090/ws`.
6. Tap **Worker token**, type the helper's `WORKER_TOKEN` and tap **Save**.
7. Tap **Battery saving**, then allow the app to run without limits. When this is
   correct, the row shows **Off**.
8. Tap **Background page window**, then turn on "Display over other apps". This step is
   optional, but we recommend it. See [Good to know](#good-to-know).
9. Go back to the first screen.
10. Tap **Start**.

The status at the top shows **Connected** with a green dot. You do not have to do
more. A permanent notification shows that the app runs.

If the app does not connect, the status shows the cause: an incorrect token, a
helper that does not run, or an incorrect address.

## Take the phone with you (Tailscale)

The phone can work away from home:

1. Install [Tailscale](https://tailscale.com) on the phone.
2. Install Tailscale on the server that runs the helper.
3. Sign in to the same account on the two devices.
4. In **Helper address**, use the server's Tailscale address. Example:
   `ws://100.101.102.103:5090/ws`.

The app then stays connected on mobile data and on all Wi-Fi networks. When PTC
shows a captcha, you get the notification and can solve it immediately. The logins
go through the phone's own connection.

## Good to know

- **The app restarts automatically.** After you tap **Start**, the app starts again
  after a reboot or an app update. It stops only when you tap **Stop**. Some phones
  (Xiaomi, Samsung, OnePlus, Huawei) have their own "autostart" or battery setting.
  On these phones, also allow the app in that setting.
- **One login at a time, if you do not change it.** When more logins come, they wait
  in a queue. See [Several logins at the same time](#several-logins-at-the-same-time).
- **The background page window.** With this permission, the login page is in a
  1-pixel window in a corner of the screen. You do not see it. Your touches go to
  the app that you use. The login page then operates like a page in a normal, open
  browser. This can decrease the number of bot checks. Without the permission, the
  app also works, but the page is fully hidden.
- **Full-screen login window.** In Settings, **Full-screen login window** shows the
  background login page full screen instead of the 1-pixel window. It needs "Display
  over other apps". The window covers other apps while a login runs. On Android 12
  and newer, the other apps also do not react to touch during that time. For captchas and
  manual login the app still opens its normal login screen. Off by default.
- **Persistent profile.** In Settings, **Persistent profile** keeps WebView page
  storage, cache and history between logins. Cookies are still cleared before each
  login and the per-route Imperva cookie jar is still restored, but the
  shared WebView profile can link accounts; use it for a single account only. The
  `reese84` page token stays in the profile and can move from one proxy to the next.
  Off by default.
- **Browser check.** When a job starts, the event log names the Android System
  WebView version and whether the page looks like Chrome (User-Agent, Client Hints,
  `navigator.webdriver`, visible automation names, page visibility, screen/window
  geometry, page vs Web Worker navigator/locale/timezone, and the expected proxy
  timezone). Warnings there point to the cause of bot-check trouble. If the WebView
  is too old, the log says to update **Android System WebView** from the Play Store.
- **Browser stealth check.** In **Settings → Device setup → Browser stealth check**
  you can run the same page script, WebView spoofing and native tap/typing path
  against a local test page. It prints the UA / Client Hints, `window.chrome`,
  injected globals, trusted-input events, WebRTC candidates, timezone and the
  BrowserAudit warnings, and saves the report to `files/diag-result.json`.
- **Hidden WebView markers.** The injected page script runs inside a private scope
  so it adds no automation globals. The page bridge is randomly named and removed
  from `window` after capture. Small compatibility patches cover missing
  `window.chrome`, hidden/focused document state, and `navigator.webdriver`.
  Failed jobs log a value-free page summary (title, visible text slice, field flags).
- **A clean profile for every login by default.** Before each login, the app deletes
  the browser's cookies, saved site data, cache, history and form data. It also turns
  third-party cookies off, like a current Chrome does. One account can therefore
  not sign in as a different account. PTC's bot check always sees a first-time
  visitor. With **Persistent profile** on, page storage and cache are kept instead
  (cookies are still cleared); see above.
- **Manual login.** Turn on **Manual login** in Settings to leave the login form to a
  person. The app opens its login screen and notification; type the credentials
  yourself. It is the most natural option for a route with frequent bot checks.
- **Reuse bot-check cookies.** **Reuse bot-check cookies** is on by default in Settings: it
  keeps only Imperva's bot-check cookies and the `reese84` page storage token for a
  route after a successful login and puts them back (HTTP-only, secure, same-site;
  storage restored at document start) on the next login through that route.
- **Update notice.** When a newer version is available, a yellow line shows below
  the app's name. Tap the line to open the download page. The app does not do this
  check itself. The helper does the check one time each day and tells the app. The
  notice does not show when:
  - the helper's check is off (`UPDATE_CHECK=false`), or
  - the helper is older than 1.2.0.

## If logins fail

- **The page shows an error in place of the login form** (often "Error 15"). PTC's
  bot check blocks the phone's connection. If the page has HTTP status 403, 429 or
  503, the app ends the login immediately. If an Error 15 page has a different status,
  the app reloads the page one time. If the page is still blocked, the app ends the
  login. Put the phone on a different connection. Mobile data usually works. Or add
  proxies (see below).
- **The event log shows "bot-check page with no captcha".** PTC showed its
  "Pardon Our Interruption" page, but no captcha came. Nobody can solve this page.
  Thus the app ends the login after 15 seconds and does not call you. A proxy that
  changes its IP address on each request usually causes this. Use a proxy that keeps
  one IP address for 10 minutes or more, or use `LOCAL`.
- **Some logins are slower.** A login as a new visitor takes about 15 seconds,
  not the usual 5. Every login starts as a new visitor, because each one gets a
  clean profile.

## Captchas

Sometimes PTC shows a captcha or a different bot check. A person must solve it.

1. The app shows a notification: **PTC challenge needs attention**.
2. Tap the notification. You can also tap **Open PTC login** in the app.
3. Solve the captcha on the screen.

The screen closes automatically when the login is complete.

## Proxies (optional)

To send PTC logins through proxies, tap **Proxies** in Settings. Type
one proxy on each line. Each login uses the next proxy on the list. The app skips a
proxy that rests after a failure. Keep the box empty to connect without a proxy.
A list with no valid proxy and no `LOCAL` line stops all logins. The app does not use
the phone's own connection in that case.

```text
LOCAL
host:port
host:port:user:pass
user:pass@host:port
socks5://host:port
ROTATING host:port:user:pass
user-session-{session}:pass@host:port
```

- `LOCAL` is the phone's own connection. It takes its turn with the proxies.
- `ROTATING` before a proxy tells the app that the proxy changes its IP address
  automatically. Use it for a provider that gives one address for many IP
  addresses. A rotating proxy does not rest after a failure, and the app skips the
  exit-IP lookup/timezone/WebRTC rewrite for it (the relay-only WebRTC guard stays).
- A proxy whose username or password contains `{session}` is resolved per worker
  and route to a stable token, for providers whose sticky-session syntax uses the
  username or password (for example `user-session-{session}:pass@host:port` or
  `user-sessid-{session}:pass@host:port`). Put it without `ROTATING` so a failed
  route rests normally. Check your provider's sticky-session format; if it uses a
  separate sticky endpoint/port instead, enter that endpoint directly.
- Use each `host:port` with one user only. Android keeps the first user of an address
  and sends it for the other users too. Thus the app uses only the first line, and it
  writes an error in the event log for each other line.
- If you change the user of an address, open the Android settings of the app and tap
  **Force stop**. Then start the app again. The **Stop** button of the app is not
  sufficient, because Android keeps the old user until the app process ends.
- When a proxy is used, the app asks a public geo-IP service (`ipwho.is`, fallback
  `ipinfo.io`) through that proxy for its exit IP and timezone (or uses the optional
  `TZ=Europe/Lisbon` annotation and a default locale from the exit country when known,
  or the optional `LANG=` annotation). Before the page loads it aligns
  `Intl`/`Date` timezone and rewrites WebRTC ICE/SDP candidates to that exit IP.
  The event log shows the exit IP/timezone it saw, or that the lookup failed; if no
  exit IP was found, the relay-only WebRTC guard stays in place. Rotating proxies
  that change IP between connections can still mismatch the lookup vs the page
  request, so use sticky sessions or same-timezone exits when possible. Locale and
  `Accept-Language` come from the `LANG=` hint or the exit country's default locale;
  a device VPN gives full alignment.
- If the helper has a proxy list (`PROXIES_FILE`), the helper sends it to the app.
  The app then uses that list in place of the **Proxies** box. The event log shows
  each new list.

- A line without `http://`, `https://` or `socks5://` at the start is an HTTP
  proxy.
- A SOCKS5 proxy with a username and a password does not work. Android does not
  support it. Use an HTTP proxy, or a SOCKS5 proxy that accepts your IP address.
- If a proxy does not work or refuses the password, that login fails. The app never
  connects without the proxy.
- Only the PTC login goes through the proxy. The proxy does not change the
  connection to the helper or the other apps on the device.

> [!CAUTION]
> The app saves the proxies and the worker token on the device without encryption.

## Several logins at the same time

Dragonite controls how many logins it sends and how fast. Two settings in the
`[auth.ptc]` part of the Dragonite config do this:

- `token_init_concurrency`: the number of logins at the same time
- `token_init_interval_seconds`: the time between logins

The app does the logins that it gets, up to its own limit. It uses the proxies in
turn. It does not wait between logins.

| Setting | Range | Default | What it does |
|---|---|---|---|
| Logins at once | 1 to 100 | 1 | The maximum number of logins that the phone does at the same time. |
| Rest a failed route | 0 to 1440 min | 10 | The time that a failed proxy (or the phone's own connection) gets no logins. 0 turns the rest off. |

Set **Logins at once** to the same number as Dragonite's
`token_init_concurrency`.

Examples:

- Dragonite sends 10 at the same time. The total is 10. There are no proxies. The
  phone does 10 logins at the same time through its own IP address.
- Dragonite sends 10 at the same time. The total is 4. There are 3 proxies. The
  phone does 4 logins at the same time and uses the proxies in turn. Thus one proxy
  has two logins. The other logins wait in the app until a login is complete.

### Rest after a failure

A proxy fails when the login page does not load through it. Possible causes: the
proxy does not work, is too slow, or refuses its username or password. A proxy also
fails when PTC or its bot check refuses the login (HTTP 403, 429 or 503). If PTC
refuses an account on the phone's own connection, that connection does not rest.

- A failed proxy gets no logins for the set time. The other proxies do its logins.
- A proxy with `ROTATING` before it does not rest. Its next login gets a new IP
  address.
- The event log shows when a proxy starts to rest and when it works again.
- When all proxies rest, the app sends an error for new logins immediately.
  Dragonite then tries again later. The logins do not wait for a proxy.
- A login that waits in the queue too long also expires locally, before the helper's
  time limit turns it into a timeout.
- Two challenges on the same route within 10 minutes rest that route for 2 minutes.
- When the worker stops, the app forgets the rests.

### Memory

The app has no limit of its own. The phone's memory is the limit.

- Each login is a full browser in a separate process. Each login uses approximately
  150 MB while it runs.
- If you ask for more than the phone has, Android stops some logins. Such a login
  fails with "login process stopped". The other logins continue.
- On a phone that also runs a game, start with 2.
- One minute after the last login is complete, the app stops the extra processes.
  This gives their memory back. The next login starts them again in approximately
  one second.

The app measures the memory of each login:

- After each login, the app writes the memory in the event log, next to the result.
  Example: "SUCCESS in 19s, 140 MB".
- The app keeps the last 10 measurements and uses the largest. It adds 70 MB for
  the page's own process, because Android does not let the app measure that process.
- Before the first login, the app uses 150 MB.

A line below the settings shows:

- the memory for one login on this phone
- the memory for your total
- the free memory now
- the number of logins that the free memory can hold

When your total needs more memory than is free, the line becomes yellow. The event
log shows the same warning when you tap **Start**. The app only warns. It still
uses your total.

### Limits

- Several logins at the same time need Android 9 or newer. On older phones, the app
  does one login at a time.
- A login that waits for a free place in the app also counts against the helper's
  time limit (70 seconds by default). Keep Dragonite's concurrency near the total.
- Every login starts with a fresh browser profile, so two logins through one proxy
  never share cookies or other state.
- When more than one login needs a captcha, each login shows its own notification.

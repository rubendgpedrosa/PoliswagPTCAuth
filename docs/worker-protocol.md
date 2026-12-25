# Worker protocol

The helper (the Go server, run as a binary or the Docker image) queues login jobs
from Dragonite and hands them to **workers**. A worker is anything that can run a
PTC login in a real browser engine:

- the browser extension's control tab, and
- the Android app (WebView).

Any number of workers can be connected at once. The helper sends each job to the
connected worker with the fewest jobs in progress.

```text
Dragonite --HTTP POST /api/v1/login-code--> helper <--WebSocket /ws-- worker(s)
```

## Connecting

```text
ws://<helper>:5090/ws?worker=<worker-id>&token=<WORKER_TOKEN>
wss://<reverse-proxy>/ws?worker=<worker-id>&token=<WORKER_TOKEN>
```

- `worker`: a stable ID for this worker instance, 1-64 chars of `[A-Za-z0-9._-]`.
  The extension uses one random ID per control tab, kept across reloads. The
  Android app uses one random ID per install. If a new connection arrives with the
  same ID as a connected one, the old connection is closed with code **4001**
  (replaced). A worker that receives 4001 must **not** reconnect. If omitted, the
  ID is `default`.
- Authentication, either one:
  - **Local:** the connection comes from the same machine (loopback), carries no
    `X-Forwarded-For`/`Forwarded`/`X-Real-IP` header, and has either an extension
    `Origin` (`chrome-extension://…`, `moz-extension://…`) or none. No token needed.
    This trusts every program and extension on that machine. Turn it off with
    `LOCAL_WORKERS=false` (the Docker image does) if anything on the machine
    forwards outside connections to the helper, such as a reverse proxy, `socat`,
    or an SSH tunnel.
  - **Token:** `token=<WORKER_TOKEN>` query parameter, or an
    `Authorization: Bearer <WORKER_TOKEN>` header (for clients that can set
    headers, such as OkHttp). The token works only if `WORKER_TOKEN` is set on the
    helper. Browser pages that are not extension pages are always refused.
- A refused connection gets HTTP 403 before the WebSocket upgrade.
- Jobs carry PTC passwords. Over anything except a private network (LAN,
  Tailscale, WireGuard), use `wss://` through a reverse proxy. Firefox-based
  browsers only allow `wss://` to hosts other than 127.0.0.1.

## Keepalive

The helper sends a WebSocket **ping** every 25s and drops the connection if no
pong or message arrives for 60s. Browsers and OkHttp answer pings automatically.
Workers should reconnect with backoff (2s, growing to at most 30s) after any close
except 4001.

## Messages

All messages are JSON text frames.

Helper → worker:

```json
{"type": "job", "id": "<uuid>", "username": "…", "password": "…", "url": "https://access.pokemon.com/…", "timeout_ms": 70000}
{"type": "cancel", "id": "<uuid>", "status": "TIMEOUT | CANCELLED | ERROR"}
{"type": "info", "helper_version": "1.2.0", "latest_version": "1.3.0"}
{"type": "proxies", "proxies": "LOCAL\nhttp://user:pass@host:port\n"}
```

`info` tells the worker which versions exist, so it can show a notice when it is out
of date. The helper sends it when a worker connects (once it knows the newest
release) and again when its daily check finds a new one. A worker compares
`latest_version` with its own version and must ignore the message if it cannot. With
`UPDATE_CHECK=false` the helper never sends it.

`proxies` is the helper's proxy list (`PROXIES_FILE`), one proxy per line, in the
same forms as the Android app's **Proxies** box. A `LOCAL` line is the worker's own
connection. `ROTATING` before a proxy marks a proxy that changes its IP address
automatically. The worker replaces its own list with it. The helper sends it when a
worker connects, before any job, and again when the file changes. Without `PROXIES_FILE`
the helper never sends it. The helper never sends a list without a usable line, and it
keeps the last good list. Thus it never sends an empty list. To use the worker's own
connection, write a `LOCAL` line. If there was never a good list, the helper answers
each login with `ERROR`. A worker that gets a list with no valid proxy and no `LOCAL`
line must refuse the login, and must not use its own connection. If a worker cannot keep
two users of one `host:port` apart, it must use only the first one. The list can hold
proxy passwords: it goes only to workers that gave the token.
Optional trailing hints `TZ=<IANA timezone>` and `LANG=<locale>` may follow a proxy
line. In Chrome the extension uses `TZ` for the page timezone, and `LANG` for the
`Accept-Language` header and `navigator.languages`. Current Chrome versions do not let an
extension change the `Intl` locale or the language of a Web Worker: these keep the
language of the browser.
Android workers also replace `{session}` in a proxy username/password with a stable
per-worker, per-route token for provider sticky-session syntax.

- `url` is always `https://access.pokemon.com/…`. Workers must still check this
  and answer `ERROR` otherwise.
- `timeout_ms` is the helper's job time limit. Workers use it for their local
  watchdog and queue expiry so a login does not linger after the caller gave up.
- `cancel`: the helper gave up on the job. Close its page. Do **not** send a
  result for it.

Worker → helper:

```json
{"type": "result", "id": "<uuid>", "status": "SUCCESS | INVALID | BANNED | ERROR", "login_code": "<code, SUCCESS only>", "route_failed": false, "reason": "…", "category": "…", "engine": "…", "route": "…"}
{"type": "challenge", "id": "<uuid>"}
{"type": "capabilities", "client": "extension | android", "engine": "…", "trusted_input": true, "manual_login": false}
```

- `capabilities` (optional): sent right after connecting (and after changing settings
  in the extension) to advertise the worker type and input mode. The helper prefers
  a real-browser extension worker over an Android WebView worker when both are
  available, and prefers an extension with trusted input or manual login over a
  synthetic-input extension. The same `client` value may also be sent as the
  `client` query parameter on the WebSocket URL.

- `route_failed` (optional): true when the proxy or connection itself failed.
  This is a main-frame HTTP 403/429/503 from the login site or a page load error. The
  worker rests that route for its cooldown and sends it no more logins. A page that
  stays unrecognized for 25 s ends the job with `ERROR` but does not rest the route.
- `reason` (optional): short human-readable detail for logs and diagnostics (for
  example "blocked by Imperva (Error 15)" or "local queue timeout").
  If PTC answers the submitted login with a 403, start the text with `refused by`. The
  helper counts these and answers `INVALID` after 2 in a row.
- `category` (optional): short machine-readable outcome label for helper statistics
  (`success`, `invalid`, `banned`, `blocked`, `no_captcha`, `proxy`, `local_timeout`,
  `load_error`, `unknown_page`, `crashed`, …).
- `engine` (optional): browser engine label, for example `android-webview 130.0…`.
  The helper groups statistics by it.
- `route` (optional): the connection that the login used. It is `direct` for the
  worker's own connection, or the proxy as `http://host:port`. It never contains the
  username or password of the proxy. The helper writes it in the log.

- `challenge`: a captcha/bot check needs a human. Only used for stats; the job
  stays open until a `result` or a `cancel`.
- If the connection drops while a job is in progress, keep the result and send it
  right after reconnecting. The helper accepts results for jobs from a dropped
  connection for 30s, then fails them with `ERROR`.

## Running a login (what a worker does)

1. Check `url` (https, host exactly `access.pokemon.com`).
2. Open it in a clean browser profile, one login at a time per worker. The
   extension opens each login in a new private (incognito) window. It closes the
   window before the next login starts, because parallel private windows share one
   profile. Without incognito permission it wipes the site's data in the normal
   profile instead. The Android app runs each slot in its own process. It wipes
   cookies, web storage, cache, history and form data before every login. Nothing
   from one login may reach the next.
3. Inject `extension/lib/pageLogic.js` and `extension/lib/inputSim.js`. On each DOM
   change, classify the page with `classifyPage(html, visibleText)`:
   - `login`: type into `input[name=email]` / `input[name=password]` character by
     character and tap the submit button with a full pointer/touch/mouse sequence
     (see `lib/inputSim.js`), once per page load.
   - `consent`: tap `[name=allow_submit]` once per page load.
   - `challenge`: tell the user (focus the tab, or a notification on Android),
     send `challenge` once, then keep watching.
   - `invalid` → result `INVALID`. `banned` → result `BANNED`.
   - `success` → result `SUCCESS` with `extractLoginCode(html)`.
   Watch hCaptcha frame requests too, because hCaptcha renders inside a cross-origin
   Imperva iframe that the page script cannot see; a request to `hcaptcha.html` means
   a person needs to solve it.
4. Also watch top-level navigations. A `pokemongo://…,code=<code>` deep link, or
   any URL **not** on `access.pokemon.com` with `?code=` / `&code=`, is the login
   code: send `SUCCESS` and close the page.
5. If the page cannot be opened, send `ERROR`.
6. Both workers have a local watchdog and expire queued jobs at the helper's
   `timeout_ms`, so a stale page never blocks later logins. The extension also closes
   login tabs left over from a previous control-page reload.

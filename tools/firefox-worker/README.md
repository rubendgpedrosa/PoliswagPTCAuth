# Firefox Playwright worker

A prototype worker for the Poliswag helper that performs PTC logins in real
Firefox through Playwright, with a visible window so a person can solve hCaptcha.

It speaks the same WebSocket protocol as the extension and Android workers:
connects to the helper, receives `job`/`cancel`/`proxies` messages, reports
`challenge` when hCaptcha needs a person, and returns `SUCCESS` with the login
code or `INVALID`/`BANNED`/`ERROR`.

## Requirements

- Node.js 20+ and Playwright 1.63.0 (its Firefox 155 build)
- A graphical session for human captcha solving unless running with `--headless`
- The helper's worker token when connecting to a helper that requires it

Install/restore the matching Playwright browser if needed:

```bash
npm install
npx playwright install firefox
```

The extension's shared `pageLogic.js`, `proxies.js` and `helperUrl.js` are read
directly from `../../extension/lib`.

## Run against the helper

```bash
WORKER_TOKEN=... node worker.js --helper ws://127.0.0.1:5091/ws
```

The login window opens on the local desktop. On hCaptcha, the worker sends a
`challenge` message and brings the Firefox window forward; solve the checkbox
and any image tiles (and any green Allow consent step) in that window.

Useful options:

```text
--headless              no window (tests; cannot solve hCaptcha)
--test                  allow http://127.0.0.1 test jobs
--worker-id ID          helper worker id (default firefox-<random>)
--proxy LINE            override the helper proxy list
--proxy-map SRC=DST     rewrite a helper proxy host:port to a local tunnel
--timezone IANA         default route timezone (default Europe/Lisbon)
--locale TAG            default route locale (default en-US)
```

### Use a proxy that only the server can reach

The helper's proxy list can name a proxy that only the server can reach. If the
server also has a SOCKS port for it, `run-local.sh` makes two SSH tunnels: one to
the helper and one to that SOCKS port (`127.0.0.1:1085` on the server). It then
starts the worker with a visible window:

```bash
HELPER_HOST=<server-ip> HELPER_ENV=<path-to-env-file> ./run-local.sh
```

`HELPER_ENV` is the file on the server that has `WORKER_TOKEN=...`. The script does
not print the token. You can set `WORKER_TOKEN` in place of `HELPER_ENV`.

## Fixture test

`test_fixture.py` starts a mock PTC flow (login → hCaptcha-like challenge →
consent page with checkbox and a scroll-gated Allow button → pokemongo login
code) and a mock helper WebSocket server, then checks the worker result. At the same
time it tests an account that PTC refuses, and a captcha before the login form with
`--proxy`:

```bash
python3 test_fixture.py            # headless
python3 test_fixture.py --headful  # opens a Firefox window briefly
```

## Notes

- Jobs are executed one at a time; each login gets a fresh Playwright context.
- Input uses Playwright's trusted mouse/keyboard events with human-like timing.
- `navigator.webdriver` is masked to `false` via an init script.
- The helper currently recognizes `client=extension|android`; this worker
  advertises the browser-extension client capability so the helper prefers it
  over Android WebView workers and groups its results under
  `engine=firefox-playwright <version>`.
- Passwords and worker tokens are never logged.

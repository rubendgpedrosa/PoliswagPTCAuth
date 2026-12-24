# Stealth validation checklist

Use this list for a real-browser validation pass against PTC. Record the result of
each check so changes to proxy, locale, input, or cookie reuse can be compared.

## Prerequisites

- A helper with a proxy list (`PROXIES_FILE`) that includes at least one non-rotating
  proxy, and at least one `LOCAL` line for comparison.
- The extension loaded in Chrome/Edge/Brave, allowed in Incognito.
- A test account that is safe to log in with manually and automatically.

## Run the automated checks first

```bash
node --test --test-force-exit test/*.js
```

Run this in `extension/`; the other suites are `./gradlew testDebugUnitTest` in
`android/`, `go test ./...` in `server/`, and `python3 test_fixture.py` in
`tools/firefox-worker/`.

## Live PTC checks

1. **Proxy hints**: add `TZ=`/`LANG=` to the proxy line and open
   `tools/leak_check.html` in the login browser profile and in a private window,
   while the proxy route is active. Compare
   the echo IP, timezone, locale, page vs worker values, WebGL/WebGL2, fonts, audio,
   media devices, permissions, extension-surface references, and WebRTC candidates.
2. **Manual vs automated login**: run one manual login and one automatic login on the
   same proxy route. Compare the `browser check:` line and the result. Record any
   worker/timezone/locale mismatch.
3. **Debugger infobar**: compare the `browser check` window geometry
   (`window=inner/outer`) with trusted input on vs manual login or OS input. Record
   `outerHeight - innerHeight` and whether the viewport difference looks like the
   Chrome debugging infobar.
4. **Error 15 / `edet`**: capture a failing login as a HAR with content and run:

   ```bash
   python3 tools/har403.py ~/Downloads/access.pokemon.com.har
   ```

   Record the `imperva edet:` line and whether the Error 15 page resolves after the
   Imperva JS check reload.
5. **Cookie inventory and `___utmvc`**: from the same HAR, record which response
   cookies appear (`reese84`, `incap_ses_*`, `visid_incap_*`, `___utmvc`,
   `x-d-token`). If `___utmvc` is present, test cookie reuse with it captured and
   without it, and watch for `/_Incapsula_Resource` activation requests.
6. **`reese84` reuse**: compare success and challenge rates with cookie reuse on vs
   off, and when the exit IP changes. Check whether the page+storage state matches
   the cookie jar.
7. **WebRTC under proxy**: run the leak check with a STUN server while the proxy is
   active. Record whether candidates are absent (extension
   `disable_non_proxied_udp`), relay-only, or rewritten to the exit IP.
8. **Incognito**: run fingerprint test pages in a normal profile vs a private window.
   Record any incognito-specific flags.
9. **Extension surface**: check the leak-check warning for `chrome-extension://` DOM
   references and confirm there are no `web_accessible_resources` or main-world
   script injections.

## Open follow-ups from this checklist

- `___utmvc` activation: only implement a separate activation request if PTC sends
  the cookie and reuse without activation is rejected.
- Per-route persistent profiles: only add if incognito or fresh-profile state shows a
  repeatable failure.
- Extension WebRTC zero-candidate policy: revisit only if PTC/Imperva appears to
  penalise absent candidates.
- Windows/macOS OS-level input: add only if CDP-free input is needed outside Linux.

# Advanced settings and checks

You do not need this page for a normal setup. The [main README](../README.md) has the
setup steps.

## Extension options

Open the control tab, then **Settings → Input**. The default values are correct for
most users.

| Option | Default | What it does |
|---|---|---|
| **Trusted input** | on | Sends real clicks and keys through `chrome.debugger`. Chrome shows a debugging bar during a login. Chrome, Edge and Brave only. |
| **OS-level input (Linux prototype)** | off | Sends clicks and keys through a Linux program and `/dev/uinput`. |
| **Manual login** | off | Opens the login window, and a person types the username and password. |
| **Persistent profile (normal window)** | off | Uses the normal browser profile in place of a private window. |
| **Reuse bot-check cookies** | on | Keeps the bot-check cookies of a route after a successful login. The next login on that route uses them. |
| **Activate Imperva resource (experimental)** | off | On an Error 15 page, loads the bot-check script of that page one time before the reload. |
| **Warm bot-check cookies in the background** | off | Opens the login site in a private window while no login runs, to get the bot-check cookies first. |

### OS-level input

- It needs Python 3, a graphical session, write access to `/dev/uinput` and one
  install step. See
  [`extension/native/linux/README.md`](../extension/native/linux/README.md).
- The login window must have the focus.
- If the program is not available or refuses an input, the extension writes the cause
  in the log. It then uses trusted input, if that option is on.
- The timezone, the language and the saved `reese84` token still use the debugger.

### Manual login

Use it with Firefox and Zen, because they cannot send trusted input. Also use it to
compare a login by a person with an automatic login.

### Persistent profile

> [!CAUTION]
> Use this option for one account only. PTC can link accounts that share a profile.

The extension deletes the PTC cookies before and after each login. The page storage and
the cache stay. The `reese84` page token also stays, and it can move from one proxy to
the next.

### Reuse bot-check cookies

The extension keeps only `visid_incap_*`, `incap_ses_*`, `nlbi_*`, `reese84`,
`___utmvc`, `x-d-token` and the `reese84` token in the page storage. It never keeps PTC
session cookies or account data.

### Warm bot-check cookies in the background

- It uses proxy traffic while Dragonite sends no logins.
- Without a proxy list from the helper, it uses the browser's own connection.
- If **Reuse bot-check cookies** is off, each set of cookies is for one login only. The
  extension then opens the login site again before the next login.
- The extension must have **Allow in Incognito**.
- It stops immediately when a login comes.
- After a failure, that route rests for 5 minutes.
- It does not use proxies with `ROTATING`.

### Without private windows

If **Allow in Incognito** is off, the logins use the normal profile. The extension then
deletes the data of the PTC site before each login.

## The login window must be visible

Chrome makes a page slow when its window is hidden, covered or minimized. The login can
then be too slow for the helper's time limit. The extension puts the login window in
front and waits a maximum of 8 seconds for it. If the page stays hidden, the login fails
with "login page is hidden or occluded".

For a PC that nobody uses, start Chrome with these options:

```bash
google-chrome \
  --disable-background-timer-throttling \
  --disable-backgrounding-occluded-windows \
  --disable-renderer-backgrounding \
  --disable-features=CalculateNativeWinOcclusion
```

## Error codes

When the block page has an error code, the log shows it.

| Code | Meaning | What to do |
|---|---|---|
| Error 12 | A captcha is necessary. | Solve the captcha. |
| Error 15 | The bot check blocked the page. | Use a different connection or proxy. |
| Error 16 | The IP address is permanently blocked. | Do not use this IP address. |
| Error 17 | There were too many requests. | Let this connection rest. |

Error 15 is sometimes only a check that the browser must complete. Thus the extension
reloads the page one time. If the page is still blocked, the login fails and the route
rests.

## Proxies: technical details

- These sites go through the proxy: all `pokemon.com` sites, the page
  that PTC opens after a good login (`www.pokemongolive.com`) and the hCaptcha page.
- In Chrome/Edge/Brave, while a proxied login uses a non-rotating proxy, the extension
  asks `ipwho.is` (falling back to `ipinfo.io`) through the proxy for the exit IP and
  timezone, and applies the timezone (plus a default locale when the exit country is
  known) to the login tab. Firefox/Zen use the proxy line's `TZ=`/`LANG=` hints
  instead. A rotating proxy skips the exit lookup.
- During a login through a proxy, the extension sets the WebRTC policy of the browser to
  `disable_non_proxied_udp`. WebRTC then cannot show your real IP address. The extension
  sets the previous value again after the login.
- Two challenges on one route in 10 minutes make that route rest for 2 minutes. A proxy
  with `ROTATING` does not rest.
- `TZ=` and `LANG=` set the timezone, the language and the `Accept-Language` header of
  the page; a `TZ=` hint takes priority over the looked-up exit timezone. Some values
  do not reach Web Workers. Use values that agree with the location of the proxy.
- The Android app applies `LANG=` to `navigator.language`/`navigator.languages` and
  the `Accept-Language` header, and derives a default locale from the exit country
  when known.
- If the helper connection stops during a login, the extension closes the login tab
  after a time limit.

## Browser check in the log

At the start of a login, the extension writes a **browser check** line. It compares the
values that the browser sends with the values that the page sees:

- the User-Agent and the Client Hints
- the language and the `Accept-Language` header
- the timezone
- the window and screen size
- the values in a Web Worker

The log also shows which input type the login used. For a failed login, the log has a
short summary of the page. The summary never contains the values of the fields.

## Leak check

The helper has a read-only test address, `/api/v1/echo`. It returns the address of the
caller and the browser headers. It never returns cookies or tokens.

1. Open [`tools/leak_check.html`](../tools/leak_check.html) in the browser that does the
   logins.
2. Change the echo URL to the address and port of your helper.
3. Click **Run check**.

The page shows differences in the browser values and the IP addresses that WebRTC shows.
If the helper is on your own network, the test address sees only a private IP address.
To compare public IP addresses, use a helper address on the internet with HTTPS.

## Debugger infobar

While `chrome.debugger` is attached, Chrome shows a "started debugging this browser"
infobar. It reduces the page viewport (`innerHeight`) without changing `outerHeight`
and can itself be an automation signal. The extension attaches the debugger only when
trusted input or route emulation/storage needs it, and the browser check reports the
window geometry. Use OS-level input or manual login to avoid CDP input, and compare
the browser check line with and without a proxy hint to measure the infobar effect.

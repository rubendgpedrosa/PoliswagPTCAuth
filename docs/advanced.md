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
| Error 15 | The bot check blocked the page. | The worker reloads the page one time automatically. If it is still blocked, use a different connection or proxy. |
| Error 16 | The IP address is permanently blocked. | Do not use this IP address. |
| Error 17 | There were too many requests. | Let this connection rest. |

Error 15 is sometimes only a check that the browser must complete. Thus the extension
reloads the page one time. If the page is still blocked, the login fails and the route
rests.

## Proxies: technical details

- These sites go through the proxy: all `pokemon.com` sites, the page
  that PTC opens after a good login (`www.pokemongolive.com`) and the hCaptcha page.
  The extension does not look up the IP address or the timezone of the proxy.
- During a login through a proxy, the extension sets the WebRTC policy of the browser to
  `disable_non_proxied_udp`. WebRTC then cannot show your real IP address. The extension
  sets the previous value again after the login.
- Two challenges on one route in 10 minutes make that route rest for 2 minutes. A proxy
  with `ROTATING` does not rest.
- `TZ=` and `LANG=` set the timezone, the language and the `Accept-Language` header of
  the page. Some values do not reach Web Workers. Use values that agree with the
  location of the proxy.
- The Android app applies `LANG=` to `navigator.language`/`navigator.languages` and
  the `Accept-Language` header.
- If the helper connection stops during a login, the extension closes the login tab
  after a time limit.

## Browser check in the log

At the start of a login, the extension writes a **browser check** line. It compares the
values that the browser sends with the values that the page sees:

- the User-Agent and the Client Hints
- the language and the `Accept-Language` header
- the timezone
- the window and screen size

The log also shows which input type the login used. For a failed login, the log has a
short summary of the page. The summary never contains the values of the fields.

The extension also compares the browser values with each other. One fact that two values
report in two ways is a stronger signal than either value alone. The line gives a warning
for these conditions:

- the Chrome version in the User-Agent and in the Client Hints
- the platform in the User-Agent and in the Client Hints
- the `Mobile` token in the User-Agent and `navigator.userAgentData.mobile`
- `navigator.maxTouchPoints` and the two `pointer` media queries
- the first entry of `navigator.languages` and `navigator.language`
- a software WebGL renderer, because the canvas then disagrees with the GPU
- an empty plugin list in a desktop Chromium browser
- `screen.availWidth` larger than `screen.width`

## Browser shape

The extension can record the values of your browser one time. It then compares each login
with that recording. The recording is the baseline of this machine. It shows when the
login window is different from the browser that you use every day.

1. Open **Settings → Browser shape**.
2. Click **Record browser shape**. The extension opens a window of the kind that a login
   uses and reads the browser values two times.
3. Read the **browser shape** line after the next login.

A recording loads the login site two times, so it needs a few seconds. Start it while no
login runs: the extension refuses to record during a login or a warm-up. The recording is
a visit, not a login. It clears nothing: the cookies of that visit stay in the profile,
as they do after a warm-up, and the next login clears them by its own rules.

The recording holds about 120 values:

- the User-Agent and the Client Hints
- the screen and the device pixel ratio
- the GPU and the WebGL values
- the canvas output as a hash of 8 characters, and the audio output as a sum
- the widths of 11 fonts
- the language, the time zone and the `Intl` values
- the media devices, the codecs and the CSS support

The line in the log names the fields that differ:

```text
job 1a2b — browser shape: matches the baseline
job 1a2b — browser shape: webgl.unmasked_renderer: ANGLE (Intel, Mesa Intel(R) UHD Graphics 630) -> ANGLE (Google, SwiftShader), and 1 more
```

### The recording must come from this machine

Record the baseline on the machine that does the logins. A recording from another machine
describes that machine: its GPU, its fonts and its screen. A difference against it is not
a change in your browser.

The **Import** button refuses a file from another platform or another browser. An export
is a record that you can keep. You can import it again later on the same machine.

The extension reads the values. It writes nothing into the page and changes nothing in
it.

### Fields that change

The extension reads the browser values two times. A field that differs between the two
readings is not usable as a baseline. The extension keeps the field and ignores it in each
comparison. The log names those fields after the recording.

The values of one browser session do not change, so the extension reads them one time for
each control tab. The recording does that read, or the first login after the control tab
starts. The other logins use that copy, so a login reads the values only when the control
tab has none.

A browser update changes the User-Agent version and the Client Hints version. Record the
baseline again after a large update.

Firefox and Zen with `privacy.resistFingerprinting` give new canvas and audio values for
each session. The canvas hash and the audio sum then differ at every start. Record again,
or read the other fields of the line and ignore those two.

Some values follow the proxy hints on purpose. On a route with `TZ=`, the time zone and
the formatted date do not count as differences. On a route with `LANG=`, the language and
the `Intl` values do not count. The extension keeps the two groups apart: `TZ=` does not
hide a wrong language, and `LANG=` does not hide a wrong time zone.

The window size is not part of the recording. The debugger infobar changes the viewport
height, so a login with trusted input would differ from the recording on every run. The
**browser check** line reports the window size.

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

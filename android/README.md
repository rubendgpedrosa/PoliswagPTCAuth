# Poliswag Passport — Android app

This app turns an Android phone or box into a **worker** for Poliswag Passport. The
helper sends it PTC logins; the app does each login in a built-in browser and sends
the login code back.

It runs in the background, so it can share a device with another app (for example a
scanner device that is running the game).

## What you need

- An Android 8.0 or newer device.
- A running Poliswag Passport helper with `WORKER_TOKEN` set. See the
  [main README](../README.md#setup).
- The APK from the project's **Releases** page.

## Setup

1. Install the APK and open **Poliswag Passport**.
2. Allow notifications when asked.
3. Fill in the two boxes:
   - **Helper address:** the helper's address, for example
     `ws://192.168.1.10:5090/ws`.
   - **Worker Token:** the same value as `WORKER_TOKEN` on the helper.
4. Tap **Allow background page window** and switch on "Display over other apps".
   This is optional but recommended (see below).
5. Tap **Turn off battery saving for this app** so Android does not put the app to sleep.
6. Tap **Start**.

The status at the top should say **Connected**, with a green dot. That's it: leave the app alone and it does
its job. A permanent notification shows that it is running.

If it does not connect, the status says why (wrong token, helper not running,
wrong address).

> [!WARNING]
> Logins contain PTC passwords. Use a `ws://` address only on your own network or
> over a VPN such as Tailscale. Otherwise put the helper behind HTTPS and use a
> `wss://` address.

## Take the phone with you (Tailscale)

The phone does not have to stay at home. Install [Tailscale](https://tailscale.com)
on the phone and on the server that runs the helper, sign both in to the same
account, and use the server's Tailscale address as the helper address, for example
`ws://100.101.102.103:5090/ws`.

The app then stays connected on mobile data or any Wi-Fi. When PTC shows a captcha
you get the notification wherever you are and can solve it on the spot. Logins go
out through the phone's own connection.

## Good to know

- **It restarts by itself.** After you tap **Start**, the app comes back on its own
  after a reboot or an app update, until you tap **Stop**. Some phones (Xiaomi,
  Samsung, OnePlus, Huawei) have their own "autostart" or battery setting that you
  must also allow.
- **One login at a time, unless you ask for more.** If several arrive together, they
  wait in line. See [Several logins at once](#several-logins-at-once).
- **Why the "background page window"?** With that permission, the login page lives
  in a 1-pixel window in a corner of the screen. You will not notice it, and touches
  still go to the app you are using. It makes the login page behave like a page in a
  normal, open browser, which should mean fewer bot checks. Without the permission
  the app still works, with the page fully hidden.
- **Accounts never mix.** Before each login the app wipes the browser's cookies and
  saved site data, so one account cannot end up signed in as another.
- **The bot check remembers the device.** The app keeps only the cookies of the
  site's bot check, and keeps a separate set for each proxy (and one for direct
  logins). To the site, every proxy then looks like its own returning visitor. A set
  is thrown away when a login through that proxy fails or is cancelled, so a block
  picked up on one proxy never follows the device to another.

- **Update notice.** When a newer version has been released, a yellow line under
  the app's name says so; tap it to open the download page. The app does not check
  by itself: the helper checks once a day and tells the app. Nothing shows if the
  helper's check is turned off (`UPDATE_CHECK=false`) or the helper is older than 1.2.0.

## If logins keep failing

- **The page shows an error instead of the login form** (often "Error 15"): PTC's
  bot check is blocking the connection the phone is using. Switch the phone to
  another connection (mobile data usually works) or add proxies below.
- **Some logins take longer** (around 15 seconds against the usual 5): that is the
  bot check treating the phone as a new visitor. It happens on the first login
  through each proxy, and on the one after a failed login.

## Captchas

Sometimes PTC shows a captcha or another bot check that a person has to solve.

1. The app shows a notification: **PTC challenge needs attention**.
2. Tap it (or tap **Open captcha to solve** in the app).
3. Solve the captcha on screen.

The screen closes by itself when the login finishes.

## Proxies (optional)

To send PTC logins through proxies, type them in the **Proxies** box, one per line.
Each login uses the next proxy on the list that has room, in turn. Leave the box empty to connect
directly.

```text
host:port
host:port:user:pass
user:pass@host:port
socks5://host:port
```

- A line without `http://`, `https://` or `socks5://` in front is treated as an HTTP
  proxy.
- A SOCKS5 proxy with a username and password does not work (Android does not
  support it). Use an HTTP proxy, or a SOCKS5 proxy that allows your IP address.
- If a proxy is down or rejects the password, that login fails. The app never
  quietly connects without the proxy.
- Only the PTC login goes through the proxy. The connection to the helper, and
  every other app on the device, are not affected.
- Proxies and the worker token are saved on the device without encryption.

## Several logins at once

The app can run logins side by side. These settings decide how. The first two keep
the old behaviour until you change them:

| Setting | Range | Default | What it does |
|---|---|---|---|
| Logins at once, in total | 1 to 100 | 1 | The most logins the phone runs at the same time. |
| Logins at once per proxy or IP | 1 to 100 | 1 | How many of those may go through the same proxy. Without proxies, through the phone's own IP. |
| Wait between logins on the same proxy or IP | 0 to 86400 s | 20 | The shortest time between the start of one login and the start of the next through the same proxy. |
| Rest a proxy or IP after it fails | 0 to 1440 min | 10 | How long a proxy (or the phone's own connection) gets no logins after it failed to carry one. 0 turns it off. |

**Resting a failed proxy or IP.** A proxy fails when the login page cannot load
through it (it is down, times out, or refuses its username/password). A login that
PTC itself refuses does not count. The failed proxy rests for the set time while the
others take its turns, and the log says when it rests and when it works again. If
every proxy is resting, new logins are answered with an error at once, so Dragonite
retries later, instead of waiting in line until a proxy comes back. Rests are forgotten
when the worker stops.

Examples:

- 3 proxies, 1 per proxy, total 100: runs 3 at once, one on each proxy.
- 3 proxies, 2 per proxy, total 4: runs 4 at once, never more than 2 on one proxy.
- No proxies, 2 per IP, total 2: runs 2 at once from the phone's own connection.
- 100 proxies, 1 per proxy, total 100: runs 100 at once, if the phone has the memory.
- 100 proxies, 1 per proxy, total 8: runs 8 at once and takes the proxies in turn.
- 1 proxy, wait 30: one login every 30 seconds at most.

Good to know:

- The app never runs more than the proxies can take (proxies times "per proxy"). The
  event log says so when the total you asked for is higher.
- The app sets no limit of its own; the phone's memory does. Each login running at
  the same time is a whole browser in a process of its own: count on roughly 150 MB
  for each while it runs. Ask for more than the phone can hold and Android kills
  some of them. On a phone that is also running a game, start with 2. The extra ones
  are ended a minute after the last login finishes, which gives their memory back at
  once; the next login starts them again in about a second.
- **Memory: measured, then warned about.** At the end of every login the app
  measures what that login's process holds, and writes it in the event log next to
  the result ("SUCCESS in 19s, 140 MB"). It keeps the last 10 and plans with the
  largest, plus 70 MB for the page's own process, which Android does not let the
  app measure. Until the phone has run a login it uses 150 MB, which is what a login took on a
  Redmi Note 4 (about 64 MB for the app and 63 MB for the page).
- Under the settings one line shows the result: what one login takes on this phone,
  what your numbers add up to, how much is free right now and how many logins at
  once that leaves room for. When your numbers need more than is free, the line
  turns yellow, and the same warning goes in the event log when you tap **Start**.
  It only warns: the app still does what you set.
- 100 is the length of the list of processes the app ships with, which Android needs
  ahead of time. To build with more, change `MAX` in `Parallel.kt` and run
  `python3 android/tools/gen_slots.py`.
- If Android kills one of them for memory, that login fails with "login process
  stopped" and the others carry on.
- Logins that wait (for a free proxy, or for the wait time) still count against the
  helper's time limit for a login, 10 minutes by default. A long wait with many
  logins queued makes the last ones time out.
- Two logins through one proxy share that proxy's bot-check cookies. If one of them
  fails, the next login through that proxy starts as a new visitor.
- When several logins need a captcha, each gets its own notification.
- Needs Android 9 or newer. Older phones run one login at a time.

## Building it yourself

You need JDK 17, 21 or 25.

```bash
cd android
./gradlew assembleDebug testDebugUnitTest
```

The APK ends up in `app/build/outputs/apk/debug/`.

The build copies `../extension/lib/pageLogic.js` into the app, so the browser
extension and the Android app read the login page with the same code.

For a signed release build, set `POLISWAG_KEYSTORE_FILE`,
`POLISWAG_KEYSTORE_PASSWORD`, `POLISWAG_KEY_ALIAS` and `POLISWAG_KEY_PASSWORD`, then
run `./gradlew assembleRelease`.

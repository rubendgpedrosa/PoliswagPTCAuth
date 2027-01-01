# PoliswagPTCAuth — Privacy Policy

PoliswagPTCAuth is a self-hosted helper. It runs entirely on the user's own
machine and talks only to the user's own local helper process and to the
official Pokémon Trainer Club login site.

## What it handles

- **Authentication information** (Pokémon Trainer Club username and password):
  received from the user's own Dragonite instance via the local helper, used
  **only** to perform the login on `https://access.pokemon.com`, and the
  resulting login code is returned to the local helper.
- **Bot-check state (workers, only when cookie reuse is enabled):** the worker keeps
  Imperva's bot-check cookies and the `reese84` page storage token in memory for the
  route that produced them, so the next login on that route looks like a returning
  visitor. PTC session cookies, account data and credentials are never stored.
- **OS-level input native host (optional, Linux extension only):** when enabled, the
  extension sends the fixed click, key, scroll and backspace commands for a login to
  a local native-messaging process, which injects them through `/dev/uinput`. The
  host never receives credentials directly, never reads files or the clipboard, never
  logs typed text, and has no network access. It runs as the logged-in user and exits
  when the extension closes the native-messaging connection.
- **Background bot-check warming (optional, extension only):** while no login is
  running, the extension opens a private background window through the configured
  proxy (or the browser's own connection, without a proxy list) and loads the official PTC login site to collect Imperva bot-check cookies
  and the `reese84` storage token in memory for that route. No credentials are sent;
  this traffic uses the user's proxies while the feature is enabled.
- **Imperva resource activation (optional, extension only):** on an Error 15 page that
  references `/_Incapsula_Resource`, the extension may ask the page to load that
  same-origin script once. It does not load scripts from other hosts.
- **Persistent profile (optional, extension and Android):** when enabled, the worker
  keeps browser/WebView page storage, cache and profile state locally between
  logins. PTC cookies are cleared around each login and the local helper still keeps
  only the per-route bot-check state described above, but shared profile identifiers
  can link accounts; use it for a single account.
- **Browser shape baseline (optional, extension only):** the extension can record about
  120 values that the browser reports about itself. It keeps them in
  `chrome.storage.local`. The record holds the User-Agent, the screen, the GPU and the
  font widths. It holds the canvas output as a hash and the audio output as a sum. It
  also holds the language, the time zone, the plugin list, and how many cameras,
  microphones and speakers the machine reports. The recording stays on the machine that
  made it. The extension sends it to no server and writes it into no page. **Export**
  writes the whole recording to a JSON file in the browser's download folder. That file
  describes the browser, so keep it to yourself. **Clear** in
  **Settings → Browser shape** deletes the recording.

  A recording loads the login site two times from the machine's own connection, not
  through a configured proxy. That visit sets the bot-check cookies of the login site in
  the normal profile, and a later login clears them as usual.

## What it does NOT do

- It does **not** store credentials or login codes.
- It does **not** send any data to the developer.
- It does **not** send any data to third parties or analytics services.
- The extension and the Android app contact no remote servers other than the
  official Pokémon login site and the user's own helper.
- The helper, once a day, asks this project's public release page on GitHub which
  version is newest, so it can tell the user when an update exists. That request
  carries no account data and nothing about the user's setup; like any web request,
  GitHub sees the IP address it comes from. Set `UPDATE_CHECK=false` on the helper
  to turn it off.

## Contact

Questions: open an issue on the project repository.

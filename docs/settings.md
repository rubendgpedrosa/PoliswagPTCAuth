# Helper settings

The settings are environment variables. `./poliswag-passport env` shows the current
values.

| Setting | Default | What it does |
|---|---|---|
| `WORKER_TOKEN` | not set | The password for workers on other machines. Necessary in Docker. |
| `AUTH_SECRET` | not set | An optional password for Dragonite. When you set it, each login request must have it in an `x-auth-secret` header. |
| `HOST` | `127.0.0.1` | The network address that the helper listens on. Set `0.0.0.0` when Dragonite runs on another machine. The Docker image sets it. |
| `PORT` | `5090` | The port that the helper listens on. |
| `JOB_TIMEOUT_MS` | `70000` | The maximum time for a login, in milliseconds (70 seconds). After this time, the helper stops the login. Keep it some seconds below `remote_auth_timeout_seconds` in Dragonite. Example: `115000` for 120 seconds. |
| `LOCAL_WORKERS` | `true` (`false` in Docker) | Lets the extension on the helper's own PC connect without the token. |
| `EXTENSION_ORIGINS` | not set | The extension origins that may connect. Copy the origin from the control tab. When it is not set, any extension on the PC may connect. |
| `UPDATE_CHECK` | `true` | One time each day, the helper gets the newest version from this project's GitHub releases. When it is newer, the helper writes it in the log and tells the app and the extension. They then show an "update available" notice. Set `false` to stop the check. |
| `PROXIES_FILE` | not set | A file with the proxy list for the workers, one proxy per line. An empty line and a line that starts with `#` are not proxies. A `LOCAL` line is the worker's own connection. The helper sends the list to each worker when it connects, and again within 30 seconds after the file changes. The workers then use this list in place of their own. The helper never sends a list without a usable line, and it keeps the last good list. If there was never a good list, each login fails at once with `ERROR`. |
| `DISCORD_WEBHOOK_URL` | not set | A Discord webhook. The helper sends one message to it for each captcha, with the address of the worker. |
| `CAPTCHA_SCREEN_URL` | not set | A link to put in the captcha message, for example a page that shows the phone screen. |
| `TLS_KEY`, `TLS_CERT`, `WSS_PORT` | made by `cert` | Your own certificate for secure connections, and its port (`5443`). |

> [!CAUTION]
> Set `LOCAL_WORKERS=false` if a program on the helper's machine sends outside
> connections to the helper: a reverse proxy, `socat`, or an SSH tunnel to this
> port. If you do not, the helper sees these connections as local, and they connect
> without the token.

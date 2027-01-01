# Run the helper without Docker

The helper is also available as one program (a Go binary) on the Releases page.
With it, all parts can run on your browser PC. You do not need Docker or a token.
The extension on the same PC connects automatically.

```text
Dragonite  ->  helper program on your PC (port 5090)  <-  extension in your browser
```

1. Download the archive for your system.
2. Extract the archive.
3. Open a terminal in that folder.
4. Set `HOST` to `0.0.0.0` if Dragonite must reach this PC directly, from another
   machine. Without it, the helper listens on this PC only:

   ```bash
   export HOST=0.0.0.0     # Linux and macOS
   set HOST=0.0.0.0        # Windows
   ```

   Do not set it for Dragonite on this PC, and do not set it for the SSH tunnel
   below: the tunnel uses the loopback address.

5. Start the helper:

   ```bash
   ./poliswag-passport chrome          # Windows: .\poliswag-passport.exe chrome
   ```

   For Firefox or Zen, use `./poliswag-passport firefox`. This command also makes
   the local certificate that these browsers need.

   Keep the terminal open. To stop the helper, push `Ctrl+C`.

6. Install the extension. Use the procedure in
   [Option A](../README.md#option-a-chrome-extension-recommended). Do not fill in the **Helper** panel. The
   control tab finds the helper on this PC and shows **connected**.
7. Find the address of this PC:

   ```bash
   ./poliswag-passport doctor
   ```

8. Add this to the Dragonite config:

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

- **Use an SSH tunnel.** This needs no firewall change.

  > [!CAUTION]
  > A tunnel makes every connection look local to the helper. Before you use it, set
  > `LOCAL_WORKERS=false` and set `WORKER_TOKEN`. Then type the token in the extension's
  > **Worker token** field. If you do not, any program on the Dragonite machine can
  > connect to the helper without the token.

  Run this command on the browser PC:

  ```bash
  ssh -N -R 127.0.0.1:5090:127.0.0.1:5090 <user>@192.168.1.50
  ```

  Then use `http://127.0.0.1:5090/api/v1/login-code` in Dragonite.

## Firefox or Zen shows disconnected, but the helper runs

1. Stop the helper.
2. Run `./poliswag-passport cert`.
3. Start the helper again.
4. Reload the control tab.

The `cert` command makes a local certificate and tries to make Firefox trust it. If
this fails, the command shows the path of the certificate. Then import the
certificate manually.

## Workers on other devices

The program can also connect the Android app, or an extension on a different PC:

1. Set `WORKER_TOKEN` before you start the program.
2. Set `HOST=0.0.0.0`, so the other device can reach the helper.
3. Run `./poliswag-passport doctor`. It shows the addresses for the workers.

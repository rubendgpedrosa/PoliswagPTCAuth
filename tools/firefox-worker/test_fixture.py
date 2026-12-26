#!/usr/bin/env python3
"""End-to-end fixture test for worker.js with real Playwright Firefox.

Starts a tiny mock PTC site (login -> hCaptcha-ish challenge -> consent with
checkbox + lazy Allow button -> pokemongo:// login code) and a mock helper
WebSocket server, runs the worker headless, and checks the reported result.

Two more cases run at the same time: PTC refuses the account with HTTP 403 (the
proxy must rest), and a captcha before the login form with a --proxy override.
The last case is the same refusal while the helper connection is down: the worker must
send the result after it reconnects.
"""

import asyncio
import json
import os
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import websockets

EXPECTED_USER = "fixtureuser"
EXPECTED_PASS = "FixturePass123"
LOGIN_CODE = "FIXTURECODE123"

CAPTCHA_FIRST = """<!doctype html>
<html><head><title>PTC fixture captcha</title></head>
<body>
<p>Please verify you are a human</p>
<iframe src="https://newassets.hcaptcha.com/captcha/v1/x/static/hcaptcha.html#frame=challenge"></iframe>
<script>setTimeout(function () { location.href = '/login?solved=1'; }, 1600);</script>
</body></html>"""


class FixtureHandler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def send_html(self, code, body):
        raw = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        state = self.server.state
        state["requests"].append(("GET", path))
        if path == "/oauth2/auth":
            self.send_response(302)
            self.send_header("Location", "/login?login_challenge=fixture")
            self.end_headers()
            return
        if path == "/login" and state["case"] == "captcha-first" and parsed.query != "solved=1":
            self.send_html(200, CAPTCHA_FIRST)
            return
        if path == "/login":
            body = f"""<!doctype html>
<html><head><title>PTC fixture login</title></head>
<body>
<h1>Log in to your Pokémon Trainer Central account</h1>
<form method="post" action="/login">
  <input name="username" autocomplete="username">
  <input name="password" type="password" autocomplete="current-password">
  <button type="submit">Log In</button>
</form>
</body></html>"""
            self.send_html(200, body)
            return
        if path == "/consent":
            filler = "".join(
                f"<p>Consent section {i}: please read this before allowing access to your account.</p>"
                for i in range(1, 60)
            )
            body = f"""<!doctype html>
<html><head><title>PTC fixture consent</title>
<style>body {{ margin: 0; padding: 24px; font-family: sans-serif; }}</style></head>
<body>
<h1>Allow Pokémon GO to access your account</h1>
{filler}
<label><input id="accept" type="checkbox"> I agree to allow access</label>
<button id="allow" name="allow_submit" type="button" disabled>Allow</button>
<script>
  function update() {{
    const nearBottom = (window.innerHeight + window.scrollY) >=
      (document.documentElement.scrollHeight - 60);
    const checked = document.getElementById('accept').checked;
    document.getElementById('allow').disabled = !(nearBottom && checked);
  }}
  window.addEventListener('scroll', update, {{ passive: true }});
  document.getElementById('accept').addEventListener('change', update);
  document.getElementById('allow').addEventListener('click', function () {{
    location.href = '/dl?app=pokemongo&code={LOGIN_CODE}';
  }});
  update();
</script>
</body></html>"""
            self.send_html(200, body)
            return
        if path == "/dl":
            body = f"""<!doctype html>
<html><head><title>PTC fixture success</title></head>
<body>
<a href="pokemongo://state=fixturestate,code={LOGIN_CODE}">Continue</a>
<p>Login complete</p>
</body></html>"""
            self.send_html(200, body)
            return
        self.send_html(404, "not found")

    def do_CONNECT(self):
        # The fixture is also the --proxy target, so no request leaves this computer.
        self.send_error(502)

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        state = self.server.state
        state["requests"].append(("POST", path))
        length = int(self.headers.get("Content-Length", "0") or 0)
        raw = self.rfile.read(length).decode("utf-8", "replace")
        form = urllib.parse.parse_qs(raw)
        if path == "/login":
            state["login_posts"] += 1
            if state["case"] == "dropped":
                time.sleep(1)  # the helper closes the connection in this time
            if state["case"] in ("refused", "dropped"):
                raw = b"<html><body>Forbidden</body></html>"
                self.send_response(403)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("X-Iinfo", "9-123-0 0NNN RT(1 2) q(0 0 0 -1) r(0 0)")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)
                return
            user = (form.get("username") or [""])[0]
            password = (form.get("password") or [""])[0]
            if user != EXPECTED_USER or password != EXPECTED_PASS:
                body = """<!doctype html>
<html><head><title>PTC fixture login</title></head>
<body>
<p>Your username or password is incorrect</p>
<form method="post" action="/login">
  <input name="username"><input name="password" type="password">
  <button type="submit">Log In</button>
</form>
</body></html>"""
                self.send_html(403, body)
                return
            body = """<!doctype html>
<html><head><title>PTC fixture challenge</title></head>
<body>
<h1>Additional security check is required</h1>
<p>Please verify you are a human</p>
<div class="h-captcha"></div>
<script>
  setTimeout(function () { location.href = '/consent'; }, 1600);
</script>
</body></html>"""
            self.send_html(200, body)
            return
        self.send_html(404, "not found")


def start_http(case):
    server = ThreadingHTTPServer(("127.0.0.1", 0), FixtureHandler)
    server.state = {"case": case, "login_posts": 0, "requests": []}
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, server.server_address[1]


async def run_test(case):
    http_server, http_port = start_http(case)
    state = http_server.state
    helper_state = {}
    got_result = asyncio.Event()

    async def helper_handler(websocket, _path=None):
        helper_list = "http://127.0.0.1:9" if case == "captcha-first" else ""
        await websocket.send(json.dumps({"type": "proxies", "proxies": helper_list}))
        helper_state["connections"] = helper_state.get("connections", 0) + 1
        if helper_state["connections"] == 1:
            await websocket.send(json.dumps({
                "type": "job",
                "id": "fixture-job-1",
                "username": EXPECTED_USER,
                "password": EXPECTED_PASS,
                "url": f"http://127.0.0.1:{http_port}/oauth2/auth?fixture=1",
                "timeout_ms": 30000,
            }))
            if case == "dropped":
                while state["login_posts"] == 0:
                    await asyncio.sleep(0.05)
                await websocket.close()
                return
        result = None
        challenge = False
        deadline = time.time() + 35
        while time.time() < deadline and not got_result.is_set():
            try:
                raw = await asyncio.wait_for(websocket.recv(), timeout=max(1, deadline - time.time()))
            except asyncio.TimeoutError:
                break
            msg = json.loads(raw)
            if msg.get("type") == "challenge":
                challenge = True
                print("helper: challenge received", flush=True)
            elif msg.get("type") == "result":
                result = msg
                break
        helper_state["result"] = result
        helper_state["challenge"] = challenge
        got_result.set()

    async with websockets.serve(helper_handler, "127.0.0.1", 0) as ws_server:
        helper_port = ws_server.sockets[0].getsockname()[1]
        here = os.path.dirname(os.path.abspath(__file__))
        worker_args = [
            "node", os.path.join(here, "worker.js"),
            "--helper", f"ws://127.0.0.1:{helper_port}/ws",
            "--worker-id", "firefox-fixture-test",
            "--test",
        ]
        if case == "captcha-first":
            worker_args += ["--proxy", f"http://127.0.0.1:{http_port}"]
        if "--headful" not in sys.argv:
            worker_args.append("--headless")
        proc = await asyncio.create_subprocess_exec(
            *worker_args,
            cwd=here,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
        )
        output = []

        async def reader():
            while True:
                line = await proc.stdout.readline()
                if not line:
                    break
                text = line.decode("utf-8", "replace").rstrip()
                output.append(text)
                print(f"{case}:", text, flush=True)

        reader_task = asyncio.create_task(reader())
        try:
            await asyncio.wait_for(got_result.wait(), timeout=40)
        except asyncio.TimeoutError:
            print("test timed out waiting for the worker result", flush=True)
        try:
            proc.terminate()
        except ProcessLookupError:
            pass
        try:
            await asyncio.wait_for(proc.wait(), timeout=5)
        except (asyncio.TimeoutError, ProcessLookupError):
            try:
                proc.kill()
            except ProcessLookupError:
                pass
            try:
                await proc.wait()
            except ProcessLookupError:
                pass
        await reader_task
        http_server.shutdown()

    result = helper_state.get("result")
    if case in ("refused", "dropped"):
        ok = bool(
            result
            and result.get("status") == "ERROR"
            and result.get("reason", "").startswith("refused by PTC")
            and result.get("route_failed") is True
            and helper_state["connections"] == (2 if case == "dropped" else 1)
        )
    else:
        ok = bool(
            result
            and result.get("status") == "SUCCESS"
            and result.get("login_code") == LOGIN_CODE
            and helper_state.get("challenge") is True
            and state["login_posts"] == 1
        )
    if case == "captcha-first":
        ok = ok and any(f"proxy http 127.0.0.1:{http_port}" in line for line in output)
    print(f"\n--- summary: {case} ---")
    print("result:", json.dumps(result, indent=2))
    print("challenge:", helper_state.get("challenge"), "login_posts:", state["login_posts"])
    print("requests:", state["requests"])
    print("PASS" if ok else "FAIL")
    return 0 if ok else 1


async def main():
    codes = await asyncio.gather(*(run_test(c) for c in ("success", "refused", "captcha-first")))
    # Not a fourth Firefox at the same time: a job has only 30 seconds.
    return max(*codes, await run_test("dropped"))


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))

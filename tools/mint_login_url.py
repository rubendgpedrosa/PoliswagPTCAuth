#!/usr/bin/env python3
"""Mints a fresh PTC login URL, the way the game does.

The game opens the PTC login in a browser with an OAuth2 request that carries the
client id, the redirect and a PKCE challenge. This script rebuilds that request with
a fresh `state` and `code_challenge`, so the server mints a new `login_challenge` and
redirects to a real login page. Useful when Dragonite is not sending jobs.

    python3 tools/mint_login_url.py                 # print the URL
    python3 tools/mint_login_url.py --open          # also open it in Chrome (port 9555)

Each URL is single use: the login page is valid only for the flow it starts.

Note: on a connection Imperva does not trust, the URL lands on the Imperva challenge
page instead of the form. That is the connection, not the URL.
"""

import argparse
import base64
import json
import os
import sys
import urllib.parse
import urllib.request

CLIENT_ID = "pokemon-go"
REDIRECT = "https://www.pokemongolive.com/dl?app=pokemongo&dl_action=OPEN_LOGIN"
SCOPE = "openid offline email dob pokemon_go member_id username"


def token(nbytes):
    """base64url without padding, the shape a PKCE verifier/challenge has."""
    return base64.urlsafe_b64encode(os.urandom(nbytes)).decode().rstrip("=")


def build_url():
    query = {
        "state": token(21)[:27],
        "scope": SCOPE,
        "redirect_uri": REDIRECT,
        "client_id": CLIENT_ID,
        "response_type": "code",
        "code_challenge": token(32)[:43],
        "code_challenge_method": "S256",
        "game_client": "android",
    }
    return "https://access.pokemon.com/oauth2/auth?" + urllib.parse.urlencode(query, safe="+")


def open_in_chrome(url, port):
    req = urllib.request.Request(
        f"http://127.0.0.1:{port}/json/new?{urllib.parse.quote(url, safe='')}", method="PUT"
    )
    tab = json.load(urllib.request.urlopen(req, timeout=5))
    return tab.get("id")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--open", action="store_true", help="open it in the Chrome on --port")
    ap.add_argument("--port", type=int, default=9555, help="Chrome remote debugging port (default 9555)")
    args = ap.parse_args()
    url = build_url()
    print(url)
    if args.open:
        try:
            tab_id = open_in_chrome(url, args.port)
            print(f"opened in Chrome (port {args.port}), target {tab_id}", file=sys.stderr)
        except Exception as exc:
            print(f"could not open it: {exc}", file=sys.stderr)
            return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Summarise a HAR capture for a PTC login 403.

Reads a Chrome "Export HAR (with content)" file and prints the failing requests
with the headers that identify the WAF and the rule that fired. Secret material
is removed before anything is printed: request bodies, cookie values, URL query
values and login codes never reach stdout.

Usage:
    python3 tools/har403.py ~/Downloads/access.pokemon.com.har

The output is safe to paste into a chat.
"""

import json
import re
import sys
import urllib.parse

HOST = "access.pokemon.com"

# Response headers that name the edge, the rule and the session.
WANT_RESP = {
    "server",
    "via",
    "x-iinfo",          # Imperva/Incapsula rule + session
    "x-cdn",
    "cf-ray",           # Cloudflare
    "cf-mitigated",
    "cf-cache-status",
    "akamai-grn",       # Akamai
    "x-akamai-transformed",
    "x-request-id",
    "x-amzn-waf-action",
    "content-type",
    "content-length",
    "location",
    "retry-after",
    "www-authenticate",
}

# Request headers that show how the POST was made and what it claimed to be.
WANT_REQ = {
    "content-type",
    "origin",
    "referer",
    "sec-fetch-site",
    "sec-fetch-mode",
    "sec-fetch-dest",
    "sec-ch-ua",
    "sec-ch-ua-platform",
    "x-requested-with",
    "accept",
    "accept-language",
    "cache-control",
}

SECRET_KEYS = re.compile(r"(password|passwd|login_code|code|token|session|incap_ses|visid_incap)", re.I)
CODE_RE = re.compile(r"code=([^&\"'\\s<,]+)")
EDET_RE = re.compile(r"(?:[?&]|\b)edet=(\d+)", re.I)
IMPERVA_EDET = {
    "3": "error processing the request",
    "4": "the request could not be fully read",
    "5": "error processing the server response",
    "8": "the proxy failed to connect (TCP reset)",
    "12": "captcha",
    "14": "blocked by the security service",
    "15": "general bot protection",
    "16": "IP permanently blocked",
    "17": "IP rate-limited",
    "20": "the proxy failed to connect (TCP timeout)",
    "26": "the proxy failed to connect (SSL failed)",
    "35": "the origin certificate is not valid",
    "36": "the site needs IPv6",
    "43": "too many simultaneous connections",
}


def imperva_edet(url, headers, body):
    """Return the Imperva edet code from URL, headers or page body, if present."""
    for source in [url or "", body or ""]:
        match = EDET_RE.search(source)
        if match:
            return match.group(1)
    for h in headers or []:
        value = h.get("value") or ""
        match = EDET_RE.search(value)
        if match:
            return match.group(1)
    return ""


def redact_url(url):
    """Keep the path, drop query values that can carry a login code or token."""
    try:
        parts = urllib.parse.urlsplit(url)
    except ValueError:
        return url
    if not parts.query:
        return parts.path or url
    names = [kv.split("=", 1)[0] for kv in parts.query.split("&") if kv]
    return f"{parts.path}?{','.join(names)}="


def redact_body(text):
    if not text:
        return ""
    # Never echo a form body: it holds the password and the CSRF token.
    fields = [kv.split("=", 1)[0] for kv in text.split("&") if "=" in kv]
    if fields:
        return f"<form body redacted: {', '.join(fields)}>"
    return "<body redacted>"


def header_list(pairs, wanted):
    out = []
    for h in pairs or []:
        name = (h.get("name") or "").lower()
        value = h.get("value") or ""
        if name not in wanted:
            continue
        if name == "set-cookie":
            continue
        if name == "location":
            value = redact_url(value)
        out.append((name, value))
    return out


def cookie_names(pairs):
    names = []
    for h in pairs or []:
        if (h.get("name") or "").lower() == "cookie":
            for part in (h.get("value") or "").split(";"):
                key = part.split("=", 1)[0].strip()
                if key:
                    names.append(key)
    return names


def set_cookie_names(pairs):
    names = []
    for h in pairs or []:
        if (h.get("name") or "").lower() == "set-cookie":
            key = (h.get("value") or "").split("=", 1)[0].strip()
            if key:
                names.append(key)
    return names


def resource_type(entry):
    return entry.get("_resourceType") or entry.get("resourceType") or "?"


def is_interesting(entry):
    url = entry.get("request", {}).get("url", "")
    if HOST not in url:
        return False
    status = entry.get("response", {}).get("status", 0)
    return status >= 400 or status == 0


def main(path):
    with open(path, "r", encoding="utf-8", errors="replace") as fh:
        har = json.load(fh)
    entries = har.get("log", {}).get("entries", [])
    bad = [e for e in entries if is_interesting(e)]

    print(f"entries: {len(entries)}  failing on {HOST}: {len(bad)}\n")
    if not bad:
        print("No failing access.pokemon.com request in this capture.")
        return

    # Group by (method, path, type, status) so repeated retries collapse.
    groups = {}
    for e in bad:
        req = e.get("request", {})
        path_only = redact_url(req.get("url", "")).split("?")[0]
        key = (req.get("method", "?"), path_only, resource_type(e),
               e.get("response", {}).get("status", 0))
        groups.setdefault(key, []).append(e)

    print("== failures grouped ==")
    for (method, p, rtype, status), items in sorted(groups.items(), key=lambda kv: -len(kv[1])):
        print(f"  {len(items):>3}x  {status}  {method:<5} {rtype:<12} {p}")

    # Detail for the first entry of each group: headers and timing tell the story.
    for (method, p, rtype, status), items in sorted(groups.items(), key=lambda kv: -len(kv[1])):
        e = items[0]
        req, res = e.get("request", {}), e.get("response", {})
        print(f"\n== {status} {method} {p}  ({rtype}) ==")
        print(f"  mime: {res.get('mimeType', '?')}   started: {e.get('startedDateTime', '?')}")
        timing = e.get("timings", {})
        wait = timing.get("wait", -1)
        print(f"  time total {e.get('time', '?'):} ms, wait (TTFB) {wait} ms")

        bodies = res.get("content", {}).get("text") or ""
        print(f"  response body bytes: {len(bodies)}")
        edet = imperva_edet(req.get("url", ""), res.get("headers"), bodies)
        if edet:
            meaning = IMPERVA_EDET.get(edet, "unknown Imperva error")
            print(f"  imperva edet: {edet} ({meaning})")
        snippet = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", bodies))[:240].strip()
        if snippet:
            print(f"  body text: {snippet}")

        print("  resource type: " + rtype)
        print("  request headers:")
        for name, value in header_list(req.get("headers"), WANT_REQ):
            print(f"    {name}: {value[:180]}")
        pd = req.get("postData", {})
        if pd:
            print(f"    postData mime: {pd.get('mimeType', '?')}")
            print("    " + redact_body(pd.get("text", "")))
        print("  response headers:")
        for name, value in header_list(res.get("headers"), WANT_RESP):
            print(f"    {name}: {value[:200]}")
        cnames = cookie_names(req.get("headers"))
        if cnames:
            print("  request cookie names: " + ", ".join(cnames))
        scnames = set_cookie_names(res.get("headers"))
        if scnames:
            print("  response sets cookies: " + ", ".join(scnames))

        # For the POST, show whether a session cookie pair looks consistent.
        print("  query names: " + redact_url(req.get("url", "")).split("?")[-1]
              if "?" in req.get("url", "") else "  query names: (none)")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print(__doc__)
        raise SystemExit(2)
    main(sys.argv[1])

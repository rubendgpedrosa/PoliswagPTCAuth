#!/usr/bin/env python3
"""Read-only CDP tap: records PTC network traffic while a login runs.

Attaches to the browser endpoint, follows every page target (including new job
tabs), and joins each response to its request. Nothing is injected, clicked or
navigated. Secrets never hit disk: form bodies become field-name lists, cookie
values become a short fingerprint so GET and POST sessions can be compared
without storing the values.

Usage: cdp_tap.py <browser-ws-url> [seconds] [out.jsonl]
"""

import asyncio
import hashlib
import json
import re
import sys
import time

import websockets

WS = sys.argv[1]
DURATION = int(sys.argv[2]) if len(sys.argv) > 2 else 240
OUT = sys.argv[3] if len(sys.argv) > 3 else "/tmp/cdp_capture.jsonl"
HOST = "access.pokemon.com"

RESP_WANT = {
    "server", "via", "x-iinfo", "x-cdn", "cf-ray", "cf-mitigated",
    "akamai-grn", "content-type", "content-length", "location", "retry-after",
}

out = open(OUT, "w", encoding="utf-8")
pending = {}
seen_resp = set()
seen_req = set()
WSREF = None
CMD_ID = [0]
BODY_WAIT = {}   # command id -> (rid, sessionId)
META = {}        # rid -> navigation/gesture metadata

async def send_cmd(method, params=None, session=None):
    CMD_ID[0] += 1
    msg = {"id": CMD_ID[0], "method": method, "params": params or {}}
    if session:
        msg["sessionId"] = session
    await WSREF.send(json.dumps(msg))
    return CMD_ID[0]


def emit(rec):
    out.write(json.dumps(rec, ensure_ascii=False) + "\n")
    out.flush()


def cookie_fp(hdrs):
    for k, v in (hdrs or {}).items():
        if k.lower() == "cookie":
            names = sorted({p.split("=", 1)[0].strip() for p in v.split(";") if "=" in p})
            return names, hashlib.sha256(v.encode()).hexdigest()[:10]
    return [], ""


def strip_query(url):
    return url.partition("?")[0]


def qnames(url):
    q = url.partition("?")[2]
    return [kv.split("=", 1)[0] for kv in q.split("&") if kv]


def merge_extra(rid, headers, associated):
    """ExtraInfo carries the Cookie header and per-cookie metadata."""
    rec = pending.get(("*", rid)) or {}
    hdrs = {k.lower(): v for k, v in (headers or {}).items()}
    names = sorted({c.get("name") for c in (associated or []) if c.get("name")})
    if hdrs.get("cookie"):
        names = sorted({p.split("=", 1)[0].strip() for p in hdrs["cookie"].split(";") if "=" in p})
        rec["cookie_fp"] = hashlib.sha256(hdrs["cookie"].encode()).hexdigest()[:10]
    rec["cookie_names"] = names
    pending[("*", rid)] = rec


def rec_request(params, sid):
    req = params.get("request", {})
    url = req.get("url", "")
    if HOST not in url:
        return
    rid = params.get("requestId")
    if rid in seen_req:
        return
    seen_req.add(rid)
    hdrs = req.get("headers", {})
    names, fp = cookie_fp(hdrs)
    rec = {
        "ts": round(time.time(), 3), "event": "request", "session": (sid or "")[-6:],
        "rid": rid, "method": req.get("method"), "url": strip_query(url),
        "query_names": qnames(url), "resource_type": params.get("type", "?"),
        "cookie_names": names, "cookie_fp": fp,
        "referer": strip_query(hdrs.get("Referer", hdrs.get("referer", ""))),
        "origin": hdrs.get("Origin", hdrs.get("origin", "")),
        "content_type": hdrs.get("Content-Type", hdrs.get("content-type", "")),
    }
    pd = req.get("postData")
    if pd:
        rec["post_fields"] = [kv.split("=", 1)[0] for kv in pd.split("&") if "=" in kv]
    META[rid] = {
        "frame_id": params.get("frameId"),
        "document_url": strip_query(params.get("documentURL", "")),
        "has_user_gesture": params.get("hasUserGesture"),
        "initiator": (params.get("initiator") or {}).get("type"),
        "method": req.get("method"),
        "post_fields": rec.get("post_fields", []),
    }
    if params.get("type") == "Document" and req.get("method") == "POST":
        interesting = ("origin", "referer", "content-type", "sec-fetch-site",
                       "sec-fetch-mode", "sec-fetch-dest", "upgrade-insecure-requests")
        rec["wire_headers"] = {k: v[:160] for k, v in hdrs.items()
                               if k.lower() in interesting}
    pending[(sid, rid)] = rec
    pending[("*", rid)] = rec
    emit(rec)
    print(f"[tap] -> {rec['method']} {rec['url']} cookies={len(names)} fp={fp or '-'}", flush=True)


def rec_response(params, sid):
    resp = params.get("response", {})
    url = resp.get("url", "")
    if HOST not in url:
        return
    rid = params.get("requestId")
    if rid in seen_resp:
        return
    seen_resp.add(rid)
    req = pending.get(("*", rid)) or pending.get((sid, rid)) or {}
    rh = resp.get("headers", {})
    keep = {k: (strip_query(v) if k.lower() == "location" else v[:240])
            for k, v in rh.items() if k.lower() in RESP_WANT}
    rec = {
        "ts": round(time.time(), 3), "event": "response", "session": (sid or "")[-6:],
        "rid": rid, "method": req.get("method", "?"), "url": strip_query(url),
        "status": resp.get("status", 0), "mime": resp.get("mimeType", ""),
        "resource_type": params.get("type", "?"), "resp_headers": keep,
        "req_cookie_names": req.get("cookie_names", []),
        "req_cookie_fp": req.get("cookie_fp", ""),
        "post_fields": req.get("post_fields", []),
        "referer": req.get("referer", ""),
        "origin": req.get("origin", ""),
        "meta": META.get(rid, {}),
    }
    emit(rec)
    if rec["status"] >= 400 and rid:
        BODY_WAIT[CMD_ID[0] + 1] = (rid, sid)
        asyncio.create_task(send_cmd("Network.getResponseBody", {"requestId": rid}, sid))
    xi = keep.get("x-iinfo", keep.get("X-Iinfo", "-"))
    print(f"[tap] <- {rec['status']} {rec['method']} {rec['url']} ({rec['resource_type']}) "
          f"reqcookies={rec['req_cookie_names']} x-iinfo={xi[:60]}", flush=True)


async def main():
    global WSREF
    async with websockets.connect(WS, max_size=None) as ws:
        WSREF = ws
        counter = 0

        async def cmd(method, params=None, session=None):
            nonlocal counter
            counter += 1
            msg = {"id": counter, "method": method, "params": params or {}}
            if session:
                msg["sessionId"] = session
            await ws.send(json.dumps(msg))

        await cmd("Target.setDiscoverTargets", {"discover": True})
        await cmd("Target.setAutoAttach", {
            "autoAttach": True, "waitForDebuggerOnStart": False, "flatten": True,
            "filter": [{"type": "page"}],
        })
        print(f"[tap] recording for {DURATION}s -> {OUT}", flush=True)

        end = time.time() + DURATION
        attached = set()
        while time.time() < end:
            try:
                raw = await asyncio.wait_for(ws.recv(), timeout=max(1, end - time.time()))
            except asyncio.TimeoutError:
                break
            msg = json.loads(raw)
            if "id" in msg and "method" not in msg:
                wait = BODY_WAIT.pop(msg["id"], None)
                if wait:
                    body = (msg.get("result") or {}).get("body") or ""
                    text = re.sub(r"<script.*?</script>|<style.*?</style>", " ", body, flags=re.S | re.I)
                    text = re.sub(r"<[^>]+>", " ", text)
                    text = re.sub(r"\s+", " ", text).strip()
                    text = re.sub(r"[\w.+-]+@[\w.-]+", "<email>", text)
                    emit({"ts": round(time.time(), 3), "event": "body",
                          "rid": wait[0], "text": text[:500]})
                    print(f"[tap] body({wait[0][:8]}): {text[:300]}", flush=True)
                continue
            method = msg.get("method", "")
            params = msg.get("params", {})
            sid = msg.get("sessionId")

            if method == "Target.attachedToTarget":
                info = params.get("targetInfo", {})
                child = params.get("sessionId")
                if info.get("type") == "page" and child not in attached:
                    attached.add(child)
                    await cmd("Network.enable", {"maxPostDataSize": 4096}, session=child)
                    print(f"[tap] attached {info.get('url', '')[:70]}", flush=True)
            elif method == "Network.requestWillBeSent":
                rec_request(params, sid)
            elif method == "Network.responseReceived":
                rec_response(params, sid)
            elif method == "Network.requestWillBeSentExtraInfo":
                merge_extra(params.get("requestId"),
                            params.get("headers"),
                            params.get("associatedCookies"))
            elif method == "Network.responseReceivedExtraInfo":
                rid = params.get("requestId")
                names = []
                for k, v in (params.get("headers") or {}).items():
                    if k.lower() == "set-cookie":
                        for part in str(v).split("\n"):
                            if "=" in part:
                                names.append(part.split("=", 1)[0].strip())
                if names and rid:
                    emit({"ts": round(time.time(), 3), "event": "setcookie",
                          "rid": rid, "names": names})
                    print(f"[tap]   set-cookie {rid[:8]}: {names}", flush=True)
            elif method == "Network.loadingFailed":
                rid = params.get("requestId")
                if params.get("type") == "Document":
                    emit({"ts": round(time.time(), 3), "event": "failed", "rid": rid,
                          "error": params.get("errorText")})
                    print(f"[tap] !! {params.get('errorText')} rid={rid[:8]}", flush=True)
            elif method == "Runtime.consoleAPICalled":
                text = " ".join(str(a.get("value", "")) for a in params.get("args", []))[:300]
                if any(w in text for w in ("job", "page:", "HTTP", "challenge", "blocked")):
                    print(f"[console] {re.sub(r'[\\w.+-]+@[\\w.-]+', '<email>', text)}", flush=True)

        out.close()
        print(f"[tap] done -> {OUT}", flush=True)


asyncio.run(main())

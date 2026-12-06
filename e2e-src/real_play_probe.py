#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (C) 2026 流播 LunaBox contributors

"""真媒体端到端探针：headless Chrome(CDP 9390) 打开 real-play.html（经 proxy_probe 的 m3u8），
读 duration/readyState/currentTime 并截图 .qa/real-play.png。收尾精确 kill 自己的 Chrome。"""
import base64
import json
import os
import subprocess
import sys
import time
import urllib.parse
import urllib.request

REPO = "/Users/kevin/bistro/lunabox"
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
CDP_PORT = 9390
PROFILE = "/tmp/rl-chrome-profile"
SHOT = os.path.join(REPO, ".qa", "real-play.png")

port, token = open("/tmp/pp.txt").read().split()
proxy_m3u8 = "http://127.0.0.1:%s/p?u=%s&t=%s" % (
    port,
    urllib.parse.quote("http://127.0.0.1:5342/index.m3u8", safe=""),
    token,
)
page_url = "http://127.0.0.1:5344/e2e-src/real-play.html?src=" + urllib.parse.quote(proxy_m3u8, safe="")
print("PAGE_URL:", page_url, flush=True)


def http_json(path, method="GET"):
    req = urllib.request.Request("http://127.0.0.1:%d%s" % (CDP_PORT, path), method=method)
    with urllib.request.urlopen(req, timeout=5) as r:
        return json.loads(r.read().decode())


proc = subprocess.Popen(
    [CHROME, "--headless=new", "--remote-debugging-port=%d" % CDP_PORT, "--remote-allow-origins=*",
     "--user-data-dir=" + PROFILE, "--no-first-run", "--disable-sync",
     "--autoplay-policy=no-user-gesture-required", "--mute-audio", "--hide-scrollbars",
     "--window-size=900,700", "about:blank"],
    stdout=open("/tmp/rl-chrome.log", "w"), stderr=subprocess.STDOUT)

ws = None
try:
    base = None
    for _ in range(40):
        time.sleep(0.5)
        try:
            v = http_json("/json/version")
            base = v
            break
        except Exception:
            continue
    if not base:
        raise SystemExit("chrome debug port never came up; log: " + open("/tmp/rl-chrome.log").read()[-800:])
    print("CHROME:", json.dumps({k: base[k] for k in ("Browser", "Protocol-Version")}), flush=True)

    tabs = http_json("/json/list")
    target = next((t for t in tabs if t.get("type") == "page"), None)
    if not target:
        target = http_json("/json/new?" + urllib.parse.quote("about:blank"), method="PUT")

    import websocket
    ws = websocket.create_connection(target["webSocketDebuggerUrl"], timeout=60,
                                     header=["Origin: http://127.0.0.1:%d" % CDP_PORT])
    _mid = 0
    _pending = {}
    events = []

    def send(method, params=None):
        global _mid
        _mid += 1
        mid = _mid
        _pending[mid] = None
        ws.send(json.dumps({"id": mid, "method": method, "params": params or {}}))
        while _pending[mid] is None:
            raw = ws.recv()
            m = json.loads(raw)
            if "id" in m and m["id"] in _pending:
                _pending[mid] = m
            elif "method" in m:
                events.append(m)
                if len(events) > 800:
                    del events[:300]
        return _pending.pop(mid)

    def ev(expr, await_promise=False):
        r = send("Runtime.evaluate", {"expression": expr, "returnByValue": True,
                                      "awaitPromise": await_promise})
        if r.get("exceptionDetails"):
            return {"__exception": json.dumps(r["exceptionDetails"])[:500]}
        return (r.get("result") or {}).get("result", {}).get("value")

    for m in ("Runtime.enable", "Page.enable", "Network.enable", "Log.enable"):
        send(m)

    send("Page.navigate", {"url": page_url})
    deadline = time.time() + 30
    while time.time() < deadline:
        time.sleep(0.4)
        st = ev("({ready:document.readyState, href:location.href})")
        if isinstance(st, dict) and st.get("ready") == "complete" and st.get("href", "").startswith("http"):
            break
    print("PAGE_STATE:", json.dumps(st), flush=True)

    # 轮询直到 loading 成功 + readyState>=3（每次短 evaluate）
    got = None
    for _ in range(60):
        time.sleep(0.5)
        got = ev("""(() => { const v = window.__v; return {
            hlsLoaded: !!window.Hls, ev: (window.__ev||[]).slice(0,40),
            duration: v ? v.duration : null, readyState: v ? v.readyState : null,
            currentTime: v ? v.currentTime : null, paused: v ? v.paused : null,
            videoW: v ? v.videoWidth : null, videoH: v ? v.videoHeight : null }; })()""")
        if isinstance(got, dict) and got.get("duration") and got["duration"] < 1e9 and (got.get("readyState") or 0) >= 3:
            break
    print("LOAD_STATE:", json.dumps(got, ensure_ascii=False), flush=True)

    # 显式 1.5s 推进采样
    a = ev("({t: window.__v.currentTime, rs: window.__v.readyState, dur: window.__v.duration})")
    time.sleep(1.5)
    b = ev("({t: window.__v.currentTime, rs: window.__v.readyState, dur: window.__v.duration})")
    # 再等到 currentTime >= 1.5（给足余量）
    for _ in range(40):
        cur = ev("window.__v.currentTime")
        if cur and cur >= 1.5:
            break
        time.sleep(0.5)
    c = ev("""(() => { const v = window.__v; return {
        duration: v.duration, readyState: v.readyState, currentTime: v.currentTime,
        paused: v.paused, videoWidth: v.videoWidth, videoHeight: v.videoHeight,
        ev: (window.__ev||[]).slice(0,60) }; })()""")
    print("T_BEFORE:", json.dumps(a), flush=True)
    print("T_AFTER_1.5S:", json.dumps(b), flush=True)
    print("FINAL:", json.dumps(c, ensure_ascii=False), flush=True)

    shot = send("Page.captureScreenshot", {"format": "png"})
    data = (shot.get("result") or {}).get("data")
    if not data:
        raise SystemExit("screenshot failed: " + json.dumps(shot)[:300])
    os.makedirs(os.path.dirname(SHOT), exist_ok=True)
    with open(SHOT, "wb") as f:
        f.write(base64.b64decode(data))
    print("SHOT:", SHOT, "bytes:", os.path.getsize(SHOT), flush=True)

    # 网络侧：页面实际请求过哪些 URL（经代理）
    reqs = [e["params"]["request"]["url"] for e in events
            if e["method"] == "Network.requestWillBeSent"]
    print("NET_REQS:", json.dumps(reqs[:30], ensure_ascii=False), flush=True)
finally:
    try:
        if ws:
            ws.close()
    except Exception:
        pass
    proc.terminate()
    try:
        proc.wait(timeout=10)
    except Exception:
        proc.kill()
    print("CHROME_KILLED pid:", proc.pid, flush=True)

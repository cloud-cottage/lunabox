# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (C) 2026 流播 LunaBox contributors

"""CDP 小客户端（qa 夹具共用）：Python 3 + websocket-client，走 Chrome DevTools Protocol。

用法：
    from cdp import CDP
    c = CDP()                  # 连 127.0.0.1:9341 的第一个 page target
    c.navigate("http://127.0.0.1:5300/")
    print(c.eval("document.body.innerText.length"))

约定：
  * send() 只返回 method 的 response；期间收到的事件进 self.events，可用 wait_event() 取。
  * eval() 返回 JSON 值（returnByValue）；异常（exceptionDetails）抛 RuntimeError。
  * 每个门自己 set_viewport / reset_storage，互不依赖前一个门的残留。
"""
from __future__ import annotations

import json
import time
import urllib.error
import urllib.request

import websocket


class CDPError(RuntimeError):
    pass


class CDP:
    def __init__(self, port: int = 9341, timeout: float = 30.0, target_index: int = 0):
        self.port = port
        self.timeout = timeout
        self.events: list[dict] = []
        self._id = 0
        ws_url = self._pick_page_ws(target_index)
        self.ws = websocket.create_connection(ws_url, timeout=timeout, suppress_origin=True)
        self.send("Page.enable")
        self.send("Runtime.enable")

    # ---------- target 发现 ----------
    def _http_json(self, path: str) -> object:
        url = f"http://127.0.0.1:{self.port}{path}"
        with urllib.request.urlopen(url, timeout=10) as resp:
            return json.loads(resp.read().decode("utf-8"))

    def _pick_page_ws(self, index: int) -> str:
        last: Exception | None = None
        for _ in range(30):
            try:
                targets = self._http_json("/json/list")
                pages = [t for t in targets if t.get("type") == "page"]
                if pages:
                    return pages[min(index, len(pages) - 1)]["webSocketDebuggerUrl"]
                # 没有 page：用 PUT 开一个（Chrome ≥111 需要 PUT）
                req = urllib.request.Request(
                    f"http://127.0.0.1:{self.port}/json/new?about:blank", method="PUT"
                )
                with urllib.request.urlopen(req, timeout=10) as resp:
                    return json.loads(resp.read().decode("utf-8"))["webSocketDebuggerUrl"]
            except Exception as err:  # noqa: BLE001 —— 等 Chrome 起来
                last = err
                time.sleep(0.3)
        raise CDPError(f"连不上 CDP :{self.port}：{last}")

    # ---------- 基本收发 ----------
    def send(self, method: str, **params) -> dict:
        self._id += 1
        mine = self._id
        self.ws.send(json.dumps({"id": mine, "method": method, "params": params}))
        while True:
            raw = self.ws.recv()
            if not raw:
                raise CDPError("CDP 连接被关闭")
            msg = json.loads(raw)
            if msg.get("id") == mine:
                if "error" in msg:
                    raise CDPError(f"{method}: {msg['error']}")
                return msg.get("result", {})
            if "method" in msg:
                self.events.append(msg)

    def wait_event(self, name: str, timeout: float | None = None) -> dict | None:
        deadline = time.time() + (timeout if timeout is not None else self.timeout)
        while time.time() < deadline:
            for i, ev in enumerate(self.events):
                if ev.get("method") == name:
                    return self.events.pop(i)
            time.sleep(0.02)
        return None

    def close(self) -> None:
        try:
            self.ws.close()
        except Exception:  # noqa: BLE001
            pass

    # ---------- 页面 ----------
    def navigate(self, url: str, wait_load: bool = True, settle: float = 0.25) -> None:
        self.send("Page.navigate", url=url)
        if wait_load:
            self.wait_event("Page.loadEventFired", timeout=20)
            # SPA/异步资源：等 document 就绪 + 短暂稳定
            deadline = time.time() + 10
            while time.time() < deadline:
                try:
                    if self.eval("document.readyState") == "complete":
                        break
                except CDPError:
                    pass
                time.sleep(0.05)
        time.sleep(settle)

    def reload(self, wait_load: bool = True) -> None:
        self.send("Page.reload", ignoreCache=False)
        if wait_load:
            self.wait_event("Page.loadEventFired", timeout=20)
        time.sleep(0.3)

    def eval(self, expr: str, await_promise: bool = True, user_gesture: bool = False) -> object:
        """求值并返回 JSON 值。expr 可以是表达式或 IIFE。"""
        res = self.send(
            "Runtime.evaluate",
            expression=expr,
            returnByValue=True,
            awaitPromise=await_promise,
            userGesture=user_gesture,
        )
        if res.get("exceptionDetails"):
            d = res["exceptionDetails"]
            text = d.get("text") or (d.get("exception") or {}).get("description") or str(d)
            raise CDPError(f"evaluate 异常：{text}")
        return res.get("result", {}).get("value")

    def eval_js(self, fn_src: str, *args: object, user_gesture: bool = False) -> object:
        """执行一段函数体源码（自动包 IIFE，args 注入为 a0..aN）。"""
        params = ",".join(f"a{i}" for i in range(len(args)))
        expr = (
            f"(function({params}){{ {fn_src} }})({','.join(json.dumps(a) for a in args)})"
        )
        return self.eval(expr, user_gesture=user_gesture)

    # ---------- 输入 ----------
    def key(
        self,
        key: str,
        *,
        code: str | None = None,
        vk: int = 0,
        modifiers: int = 0,
        text: str | None = None,
    ) -> None:
        """发一次 keydown + keyup（等价于用户按一次键）。modifiers: 1 Alt 2 Ctrl 4 Meta 8 Shift"""
        base = {
            "key": key,
            "code": code or key,
            "modifiers": modifiers,
            "windowsVirtualKeyCode": vk,
            "nativeVirtualKeyCode": vk,
        }
        self.send("Input.dispatchKeyEvent", type="keyDown", **base, **({"text": text} if text else {}))
        self.send("Input.dispatchKeyEvent", type="keyUp", **base)

    def type_text(self, text: str) -> None:
        for ch in text:
            self.send("Input.dispatchKeyEvent", type="char", text=ch)

    def mouse(self, x: float, y: float, kind: str = "mouseMoved") -> None:
        self.send(
            "Input.dispatchMouseEvent",
            type=kind,
            x=x,
            y=y,
            button="none" if kind == "mouseMoved" else "left",
            clickCount=1 if kind != "mouseMoved" else 0,
        )

    def click(self, x: float, y: float) -> None:
        self.mouse(x, y, "mouseMoved")
        self.mouse(x, y, "mousePressed")
        self.mouse(x, y, "mouseReleased")

    def click_selector(self, selector: str, *, scroll: bool = True) -> None:
        """滚动到元素（横滑条里的「查看更多」常在视口外）→ 取中心 → 真鼠标点击。"""
        if scroll:
            self.eval(
                "(function(s){const el=document.querySelector(s); if(!el) return false;"
                "el.scrollIntoView({block:'nearest', inline:'center', behavior:'auto'});"
                "return true;})(%s)" % json.dumps(selector)
            )
            time.sleep(0.12)
        box = self.eval(
            "(function(s){const el=document.querySelector(s); if(!el) return null;"
            "const r=el.getBoundingClientRect();"
            "if(r.width<=0||r.height<=0) return null;"
            "return {x:r.left+r.width/2, y:r.top+r.height/2};})(%s)" % json.dumps(selector)
        )
        if not box:
            raise CDPError(f"点不到：选择器无可见元素 {selector}")
        self.click(box["x"], box["y"])

    # ---------- 视口 / 前台 ----------
    def set_viewport(self, width: int, height: int, *, mobile: bool = False, dpr: float = 1) -> dict:
        """施加设备度量覆盖；**返回 CDP 原始返回值**（g8 施加失败时要原样打印出来）。"""
        return self.send(
            "Emulation.setDeviceMetricsOverride",
            width=width,
            height=height,
            deviceScaleFactor=dpr,
            mobile=mobile,
            screenWidth=width,
            screenHeight=height,
        )

    def clear_viewport(self) -> dict:
        """立即清除设备度量覆盖；返回 CDP 原始返回值。"""
        return self.send("Emulation.clearDeviceMetricsOverride")

    def bring_to_front(self) -> None:
        self.send("Page.bringToFront")

    def screenshot(self, path: str) -> str:
        res = self.send("Page.captureScreenshot", format="png")
        import base64

        with open(path, "wb") as f:
            f.write(base64.b64decode(res["data"]))
        return path


# ---------- 夹具安全网（qa 规则：选择器先探到再用，探不到 → SKIP，不许整门崩） ----------
class SelectorMissing(RuntimeError):
    """夹具选择器在当前 DOM 里探不到。调用方应 `emit("SKIP", ...)` 而不是让它变成 FAIL。"""


def has(c: "CDP", selector: str, timeout: float = 0.0) -> bool:
    """轮询 querySelector：timeout 秒内探到即 True（默认只探一次）。"""
    deadline = time.time() + timeout
    while True:
        try:
            if c.eval("!!document.querySelector(%s)" % json.dumps(selector)):
                return True
        except CDPError:
            pass
        if time.time() >= deadline:
            return False
        time.sleep(0.05)


def require(c: "CDP", selector: str, timeout: float = 6.0, desc: str = "") -> None:
    """探到才继续；探不到抛 SelectorMissing（带选择器 + 实际 DOM 片段前 200 字）。"""
    if has(c, selector, timeout):
        return
    raise SelectorMissing(
        f"{selector}（{desc or '选择器缺失'}）|| DOM片段：{dom_snippet(c)}"
    )


def dom_snippet(c: "CDP", limit: int = 200) -> str:
    """当前 body DOM 片段（去空白）前 limit 字——用来判断是夹具选错还是页面真空了。"""
    try:
        html = c.eval("(document.body && document.body.innerHTML) || ''") or ""
    except CDPError as err:
        return f"<读不到 DOM：{err}>"
    return " ".join(str(html).split())[:limit]


def seed_adult(c: "CDP", do_reload: bool = True) -> str:
    """把 localStorage['flow.settings'].adult 置 true（**保留其它已有字段**），再重载。

    UI-3c 起 gray 源（demo-b）受成人开关控制：不开就整批源不在 DOM 里，
    多源类门（g5/g6/g7）必须先种 adult=true 才有第二源可点。
    """
    raw = c.eval(
        "(function(){var k='flow.settings',o={};"
        "try{var s=localStorage.getItem(k);if(s){var p=JSON.parse(s);"
        "if(p&&typeof p==='object'&&!Array.isArray(p))o=p;}}catch(e){}"
        "o.adult=true;localStorage.setItem(k,JSON.stringify(o));"
        "return localStorage.getItem(k);})()"
    )
    if do_reload:
        c.reload()
    return str(raw)


def settle(c: "CDP", ms: float = 50.0, frame_cap: float = 0.4) -> None:
    """发键 / 点击之后的读数时机：等一次 rAF（headless 常被节流到 ~10fps）再补齐到至少 ms。

    rAF 与 setTimeout 赛跑、封顶 frame_cap 秒 —— 万一页面被判定 hidden、rAF 永不回调，
    这里也绝不挂死整门。
    """
    t0 = time.time()
    try:
        c.eval(
            "Promise.race(["
            "new Promise(function(r){requestAnimationFrame(function(){r(true);});}),"
            "new Promise(function(r){setTimeout(function(){r(false);}, %d);})"
            "])" % int(frame_cap * 1000)
        )
    except CDPError:
        pass
    rest = ms / 1000.0 - (time.time() - t0)
    if rest > 0:
        time.sleep(rest)


# ---------- 常用小工具 ----------
def storage_reset(c: CDP, keys: list[str] | None = None) -> None:
    """清 localStorage（默认清全部 flow.* 键）后重载页面。

    额外预置 `flow.firstRunDemo="settled"`：首启版权告知弹窗（state/first-run.ts）在
    「未 settled」时会盖住整页、吞掉门的点击 —— 门要验的是页面本身，不是首启引导，
    所以统一从「已过首启」的状态开跑。专测首启的门（若有）要自己先删这个键。
    """
    c.eval(
        "(function(keys){const rm = keys || Object.keys(localStorage).filter(k=>k.startsWith('flow.'));"
        "rm.forEach(k=>localStorage.removeItem(k));"
        "localStorage.setItem('flow.firstRunDemo','settled'); return rm;})(%s)" % json.dumps(keys)
    )
    c.reload()


def wait_for(c: CDP, expr: str, timeout: float = 8.0, desc: str = "") -> object:
    """轮询直到 expr 为真，返回其值；超时抛错。"""
    deadline = time.time() + timeout
    last: object = None
    while time.time() < deadline:
        try:
            last = c.eval(expr)
            if last:
                return last
        except CDPError:
            pass
        time.sleep(0.05)
    raise CDPError(f"等待超时（{timeout}s）：{desc or expr}；最后值={last!r}")


def text_of(c: CDP, selector: str) -> str:
    return c.eval(
        "(function(s){const el=document.querySelector(s);return el?el.innerText:'';})(%s)"
        % json.dumps(selector)
    ) or ""


def count_of(c: CDP, selector: str) -> int:
    return int(c.eval(f"document.querySelectorAll({json.dumps(selector)}).length") or 0)

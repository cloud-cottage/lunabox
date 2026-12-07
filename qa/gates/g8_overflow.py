#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (C) 2026 流播 LunaBox contributors

"""G8 · 375 窄屏横向溢出门：六路由 scrollWidth == innerWidth == 375。

判据基线（上一任实测读数，2026-12-04）：
    /、/category、/search、/library、/sources、/settings 在 375 宽下
    scrollWidth == innerWidth == 375（无横向溢出）。

断言口径：
    innerWidth 必须等于 375；documentElement.scrollWidth 与 body.scrollWidth
    都必须 ≤375（>375 即有横向溢出）。用 ≤ 而不是 == 是为了不被经典滚动条
    占掉的那十几个像素误伤——溢出的真信号是「变宽」，不是「变窄」。

夹具修正（2026-12-04 Neng 复检）：
    * 施加 Emulation.setDeviceMetricsOverride 后**轮询** innerWidth>0 且 ==375
      （最多 2s），等布局稳定再读 scrollWidth —— 上一任读到 innerWidth=0.0 是
      读早了，不是产品问题（人工复测：施加后等 1.2s → iw=375 sw=375）。
    * 2s 后 innerWidth 仍为 0 → **SKIP 并打印 setDeviceMetricsOverride 的 CDP
      返回值**，绝不静默当 FAIL。
    * 读完立刻 clearDeviceMetricsOverride（finally 里兜底也清一次）。
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from cdp import CDP, CDPError, storage_reset  # noqa: E402

GATE = "g8_overflow"
EXIT = {"PASS": 0, "FAIL": 1, "SKIP": 2}
WIDTH = 375
HEIGHT = 812
POLL_S = 2.0  # 施加覆盖后等 innerWidth 稳定的最长时间
# 2026-12-07「取消首页」：裸 `/` 会重定向到 `/category`，量溢出要显式带 `?urn=` 才是播放页
ROUTES = ["/?urn=", "/category", "/search", "/library", "/sources", "/settings"]

MEASURE_JS = """(function () {
  return {
    iw: window.innerWidth,
    sw: document.documentElement.scrollWidth,
    bw: document.body ? document.body.scrollWidth : 0,
    path: location.pathname,
  };
})"""


def emit(state: str, reading: str) -> int:
    print(f"{state} {GATE} {' '.join(str(reading).split())}")
    return EXIT[state]


def num(v, default: float = 0.0) -> float:
    try:
        return float(str(v))
    except (TypeError, ValueError):
        return default


def wait_width(c: CDP, want: float, timeout: float) -> float:
    """轮询 window.innerWidth，直到 == want 或超时；返回最后一次读数。"""
    deadline = time.time() + timeout
    last = None
    while time.time() < deadline:
        try:
            last = c.eval("window.innerWidth")
        except CDPError as err:  # 页面正在导航
            last = f"<err:{err}>"
        if num(last) == want:
            return num(last)
        time.sleep(0.1)
    try:
        last = c.eval("window.innerWidth")
    except CDPError:
        pass
    return num(last)


def main() -> int:
    ap = argparse.ArgumentParser(description="G8 375 横向溢出门")
    ap.add_argument("--base", required=True, help="http://127.0.0.1:<port>")
    ap.add_argument("--cdp", type=int, required=True, help="Chrome remote-debugging 端口")
    a = ap.parse_args()

    try:
        c = CDP(port=a.cdp)
    except Exception as err:  # noqa: BLE001
        return emit("SKIP", f"CDP 连不上 :{a.cdp}（{err}）")

    problems: list[str] = []
    rows: list[str] = []
    cleared = False

    def clear_now() -> dict:
        nonlocal cleared
        if cleared:
            return {}
        cleared = True
        try:
            return c.clear_viewport()
        except CDPError as err:  # noqa: BLE001
            return {"error": str(err)}

    try:
        c.navigate(a.base + "/?urn=")
        storage_reset(c)
        override = c.set_viewport(WIDTH, HEIGHT)  # 六路由都用 375×812（返回 CDP 原始值）

        for path in ROUTES:
            c.navigate(a.base + path)
            iw = wait_width(c, WIDTH, POLL_S)
            if iw <= 0:
                # 仍为 0 → 再施加一次覆盖，继续等（合计最多 ~2s）
                override = c.set_viewport(WIDTH, HEIGHT)
                iw = wait_width(c, WIDTH, POLL_S)
            if iw <= 0:
                clear = clear_now()
                return emit(
                    "SKIP",
                    f"{path}: 轮询 {POLL_S:.0f}s 后 innerWidth={iw!r}（Emulation 覆盖未生效）；"
                    f"setDeviceMetricsOverride 返回={json.dumps(override, ensure_ascii=False, default=str)}；"
                    f"clearDeviceMetricsOverride 返回={json.dumps(clear, ensure_ascii=False, default=str)}；"
                    f"已读到的行={' '.join(rows) or '无'}",
                )

            m = c.eval(MEASURE_JS)
            if not isinstance(m, dict):
                problems.append(f"{path}: 读不到尺寸")
                continue
            sw, bw = num(m.get("sw")), num(m.get("bw"))
            rows.append(f"{path}:{int(sw)}/{int(bw)}/{int(iw)}")
            if iw != WIDTH:
                problems.append(f"{path}: innerWidth={iw}（期望 {WIDTH}）")
            if sw > WIDTH or bw > WIDTH:
                problems.append(
                    f"{path}: 横向溢出 docEl={sw} body={bw} > {WIDTH}"
                )

        clear = clear_now()  # 读完立刻清
        reading = (
            f"375 宽六路由 docEl/body/innerWidth = {' '.join(rows)}"
            f"；clearOverride={json.dumps(clear, ensure_ascii=False, default=str)}"
        )
        if problems:
            return emit("FAIL", " | ".join(problems) + " || " + reading)
        return emit("PASS", reading)
    except CDPError as err:
        return emit("FAIL", f"执行异常：{err}")
    finally:
        try:
            clear_now()
        except Exception:  # noqa: BLE001 —— 收尾尽力而为
            pass
        c.close()


if __name__ == "__main__":
    sys.exit(main())

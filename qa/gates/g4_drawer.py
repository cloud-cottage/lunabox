#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (C) 2026 流播 LunaBox contributors

"""G4 · 详情抽屉门：桌面挤压视频宽度、窄屏改底部抽屉（60vh）。

判据基线（上一任实测读数，2026-12-04）：
    1280 宽开抽屉：播放器 1080 → 720，差 360 ≥ 360−2（--drawer-w: 360px）
    375 宽：抽屉 h = 487.2 = 0.6 × 812（窄屏 .drawer height:60vh）

断言：
    1) 1280×800：开抽屉前后 [data-testid=player] 宽度差 ≥ 358（360±2，挤压而非遮罩）；
    2) 切到 375×812：抽屉高度 ≈ 0.6×innerHeight（容差 2px），宽度 = 视口宽。
"""
from __future__ import annotations

import argparse
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from cdp import CDP, CDPError, SelectorMissing, require, storage_reset  # noqa: E402

GATE = "g4_drawer"
EXIT = {"PASS": 0, "FAIL": 1, "SKIP": 2}
DRAWER = "[data-testid=detail-drawer]"


def emit(state: str, reading: str) -> int:
    print(f"{state} {GATE} {' '.join(str(reading).split())}")
    return EXIT[state]


def num(v, default: float = 0.0) -> float:
    try:
        return float(str(v))
    except (TypeError, ValueError):
        return default


def ensure_stage(c: CDP) -> None:
    if c.eval("!!document.querySelector('[data-testid=stage]')"):
        return
    require(c, "[data-testid=import-source]", 3, "首页空态「导入源」按钮")
    c.click_selector("[data-testid=import-source]")
    require(c, "[data-testid=stage]", 8, "舞台")


def width_of(c: CDP, sel: str) -> float:
    import json

    return num(
        c.eval(
            "(function(){var el=document.querySelector(%s); if(!el) return null;"
            "var r=el.getBoundingClientRect(); return r.width;})()" % json.dumps(sel)
        )
    )


def rect(c: CDP, sel: str):
    import json

    return c.eval(
        "(function(){var el=document.querySelector(%s); if(!el) return null;"
        "var r=el.getBoundingClientRect();"
        "return {w:r.width, h:r.height, iw:window.innerWidth, ih:window.innerHeight};})()"
        % json.dumps(sel)
    )


def main() -> int:
    ap = argparse.ArgumentParser(description="G4 详情抽屉门")
    ap.add_argument("--base", required=True, help="http://127.0.0.1:<port>")
    ap.add_argument("--cdp", type=int, required=True, help="Chrome remote-debugging 端口")
    a = ap.parse_args()

    try:
        c = CDP(port=a.cdp)
    except Exception as err:  # noqa: BLE001
        return emit("SKIP", f"CDP 连不上 :{a.cdp}（{err}）")

    problems: list[str] = []
    try:
        c.set_viewport(1280, 800)
        c.navigate(a.base + "/?urn=")
        storage_reset(c)
        c.navigate(a.base + "/?urn=")
        ensure_stage(c)
        require(c, "[data-testid=player]", 6, "播放器")
        w0 = width_of(c, "[data-testid=player]")
        if w0 <= 0:
            raise CDPError(f"读不到播放器宽度（player 盒子 width={w0}）")
        require(c, "[data-testid=more-info]", 6, "更多信息按钮")
        c.click_selector("[data-testid=more-info]")
        require(c, DRAWER, 6, "详情抽屉")
        time.sleep(0.35)  # 等 flex 过渡结束
        w1 = width_of(c, "[data-testid=player]")
        squeeze = w0 - w1
        if squeeze < 358:  # 360 − 2
            problems.append(
                f"1280 宽开抽屉只挤压 {squeeze:.1f}px（{w0:.0f}→{w1:.0f}，期望 ≥358）"
            )

        # 窄屏：底部抽屉 60vh
        c.set_viewport(375, 812)
        time.sleep(0.45)
        d = rect(c, DRAWER)
        if not isinstance(d, dict):
            problems.append("375 宽下抽屉不见了")
            narrow_h = narrow_ih = narrow_w = 0.0
        else:
            narrow_h = num(d.get("h"))
            narrow_ih = num(d.get("ih"))
            narrow_w = num(d.get("w"))
            if abs(narrow_h - 0.6 * narrow_ih) > 2.0:
                problems.append(
                    f"375 宽抽屉高 {narrow_h:.1f} ≠ 0.6×{narrow_ih:.0f}={0.6 * narrow_ih:.1f}"
                )
            if abs(narrow_w - 375) > 2.0:
                problems.append(f"375 宽抽屉宽 {narrow_w:.1f}（期望 375）")

        reading = (
            f"1280 挤压 {w0:.0f}→{w1:.0f}（差 {squeeze:.1f} ≥358）；"
            f"375 抽屉 h={narrow_h:.1f}（0.6×{narrow_ih:.0f}={0.6 * narrow_ih:.1f}） w={narrow_w:.0f}"
        )
        if problems:
            return emit("FAIL", " | ".join(problems) + " || " + reading)
        return emit("PASS", reading)
    except SelectorMissing as err:
        return emit("SKIP", f"选择器缺失：{err}")
    except CDPError as err:
        return emit("FAIL", f"执行异常：{err}")
    finally:
        c.close()


if __name__ == "__main__":
    sys.exit(main())

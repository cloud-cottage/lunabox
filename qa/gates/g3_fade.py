#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (C) 2026 流播 LunaBox contributors

"""G3 · 控制栏闲置淡出 / 回显门。

判据基线（上一任实测读数，2026-12-04）：
    淡出：闲置 3s 后 opacity = 0 ✓
    回显：实测 266ms / 229ms ⇒ **判据定为 ≤500ms**

已知环境限制（重要，别把阈值改回 100ms）：
    headless=new 下 rAF 被节流到 ~10fps，frame gap 中位 95–133ms；
    一次 60ms 的 opacity 过渡在这样的帧率下天然要 2~3 帧才走完。
    阈值写 100ms 会得到与代码无关的假 FAIL，所以本门用 500ms。
    测量方式：Python 侧停表 —— 记 t0 → 派发一次真实 mousemove → 每 15ms 读
    getComputedStyle(.player-controls).opacity，首个 ≥0.99 的时刻记为回显耗时
    （含派发往返与轮询粒度 ~20ms，与基线同一口径）。

CSS 事实（src/styles.css）：.player-controls 过渡 opacity var(--fade-in-ms)=60ms；
.is-idle 时 opacity:0 + pointer-events:none，过渡 var(--fade-out-ms)=240ms。
"""
from __future__ import annotations

import argparse
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from cdp import CDP, CDPError, SelectorMissing, require, storage_reset  # noqa: E402

GATE = "g3_fade"
EXIT = {"PASS": 0, "FAIL": 1, "SKIP": 2}
CONTROLS = "[data-testid=controls]"
IDLE_MS = 3000
RECOVER_LIMIT_MS = 500.0  # 基线 266/229ms；headless rAF 节流下取 500ms


def emit(state: str, reading: str) -> int:
    print(f"{state} {GATE} {' '.join(str(reading).split())}")
    return EXIT[state]


def ensure_stage(c: CDP) -> None:
    if c.eval("!!document.querySelector('[data-testid=stage]')"):
        return
    require(c, "[data-testid=import-source]", 3, "首页空态「导入源」按钮")
    c.click_selector("[data-testid=import-source]")
    require(c, "[data-testid=stage]", 8, "舞台")


def state(c: CDP):
    return c.eval(
        "(function(){var el=document.querySelector('%s'); if(!el) return null;"
        "return {idle:el.getAttribute('data-idle'),"
        "opacity:getComputedStyle(el).opacity};})()" % CONTROLS
    )


def wait_idle(c: CDP, timeout: float = 8.0) -> dict:
    """等到 data-idle=true（IDLE_MS 之后），返回状态 dict。"""
    deadline = time.time() + timeout
    last = None
    while time.time() < deadline:
        last = state(c)
        if isinstance(last, dict) and last.get("idle") == "true":
            return last
        time.sleep(0.05)
    raise CDPError(f"控制栏没在 {timeout}s 内进入闲置态：last={last!r}")


def wake_and_measure(c: CDP) -> float | None:
    """派发一次 mousemove，返回 opacity 回到 1 的耗时（ms）；超时返回 None。"""
    box = c.eval(
        "(function(){var el=document.querySelector('[data-testid=player]');"
        "if(!el) return null; var r=el.getBoundingClientRect();"
        "return {x:r.left+r.width/2, y:r.top+r.height/2};})()"
    )
    if not isinstance(box, dict):
        return None
    t0 = time.time()
    c.mouse(float(str(box["x"])), float(str(box["y"])), "mouseMoved")
    deadline = t0 + 3.0
    while time.time() < deadline:
        st = state(c)
        if isinstance(st, dict):
            try:
                if float(str(st.get("opacity"))) >= 0.99:
                    return (time.time() - t0) * 1000.0
            except (TypeError, ValueError):
                pass
        time.sleep(0.015)
    return None


def main() -> int:
    ap = argparse.ArgumentParser(description="G3 控制栏淡出/回显门")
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
        require(c, CONTROLS, 6, "控制栏")  # 探不到 → SKIP + DOM 片段，不崩门
        require(c, "[data-testid=player]", 6, "播放器（mousemove 回显要用它的盒子）")

        # 两轮：闲置 → 淡出 → 回显（口径与基线 266/229ms 一致）
        fades: list[str] = []
        recovers: list[str] = []
        for i in (1, 2):
            time.sleep((IDLE_MS + 800) / 1000.0)  # 距上次输入 >3s
            st = wait_idle(c)
            op = str(st.get("opacity"))
            try:
                faded = float(op) <= 0.01
            except (TypeError, ValueError):
                faded = False
            fades.append(op)
            if not faded:
                problems.append(f"第{i}轮闲置后 opacity={op}（期望 0）")
            ms = wake_and_measure(c)
            if ms is None:
                problems.append(f"第{i}轮 mousemove 后控制栏未回显（>3s 仍 opacity=0）")
                recovers.append("超时")
            else:
                recovers.append(f"{ms:.0f}ms")
                if ms > RECOVER_LIMIT_MS:
                    problems.append(
                        f"第{i}轮回显 {ms:.0f}ms > {RECOVER_LIMIT_MS:.0f}ms（阈值含 headless rAF 节流余量）"
                    )

        reading = (
            f"淡出 opacity={'/'.join(fades)}; 回显 {'/'.join(recovers)} "
            f"（阈值 ≤{RECOVER_LIMIT_MS:.0f}ms，headless rAF ~10fps）"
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

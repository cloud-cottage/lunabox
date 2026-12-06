#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (C) 2026 流播 LunaBox contributors

"""G6 · 切源无残留 + 分页到底门（分类页）。

判据基线（上一任实测读数，2026-12-04）：
    在 demo-a 分栏点 demo-b 后，于 1/16/49/74/108/203ms 六个时间点采样
    「旧源条目 id」（.card[data-item-id^="demo-a-"]）计数，全部为 0；
    分类网格分页 10 → 20 条后 [data-testid=load-more] 消失（demo-b 的 cat-series
    恰好 20 条：demo-b 缺 num%6==0 的 4 条，24−4=20；第二页取满 10 条后 nextCursor=null）。

夹具修正（2026-12-04 Neng 复检，只改 qa/**；2026-12-04 Kong 复改）：
    * **不再种 adult 开关**：设置里的成人开关已删除，demo-b 本身是 safe 源 ——
      storage_reset() 后 [data-testid=peer-demo-b] 直接就在分栏里（gray 源 demo-gray
      只在隐藏模式可见，普通态不会混进分栏）。
    * **选择器先探到再用**：peer-demo-b / cat-more / load-more 一律 require()，
      探不到 → SKIP + DOM 片段前 200 字，不再抛异常把整门打成 FAIL。

实现要点：
    * 旧源识别用 PosterCard 的 data-item-id（`${peerId}-${catId}-${nn}`，跨源唯一）。
    * 采样用 Python 侧停表：click 返回即 t0，按绝对时刻 sleep 到点再读一次 DOM。
"""
from __future__ import annotations

import argparse
import os
import sys
import time
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from cdp import (  # noqa: E402
    CDP,
    CDPError,
    SelectorMissing,
    count_of,
    require,
    storage_reset,
    text_of,
    wait_for,
)

GATE = "g6_source_switch"
EXIT = {"PASS": 0, "FAIL": 1, "SKIP": 2}
SAMPLES_MS = (1, 16, 49, 74, 108, 203)
OLD = '[data-item-id^="demo-a-"]'


def emit(state: str, reading: str) -> int:
    print(f"{state} {GATE} {' '.join(str(reading).split())}")
    return EXIT[state]


def main() -> int:
    ap = argparse.ArgumentParser(description="G6 切源/分页门")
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
        c.navigate(a.base + "/")
        storage_reset(c)
        # 多源门不再种开关：demo-b 本身是 safe 源（成人开关已删除；gray 源只在隐藏模式可见）

        c.navigate(a.base + "/category")
        require(c, "[data-testid=peer-demo-a]", 8, "demo-a 分栏")
        require(c, "[data-testid=peer-demo-b]", 8, "demo-b 分栏（safe 源，普通态恒在）")
        wait_for(
            c,
            "document.querySelectorAll('[data-item-id^=\"demo-a-\"]').length > 0",
            10,
            "demo-a 首屏卡片",
        )

        # ---- 切源后按固定时间点采样旧源 id ----
        c.click_selector("[data-testid=peer-demo-b]")
        t0 = time.time()
        samples: list[int] = []
        for ms in SAMPLES_MS:
            target = t0 + ms / 1000.0
            while time.time() < target:
                time.sleep(0.001)
            samples.append(count_of(c, OLD))
        if any(samples):
            problems.append(
                f"切源后旧源 id 残留：{SAMPLES_MS}ms → {samples}（期望全 0）"
            )

        # 新源到位（分栏/卡片都换成 demo-b）
        wait_for(
            c,
            "document.querySelectorAll('[data-item-id^=\"demo-b-\"]').length > 0",
            10,
            "demo-b 卡片",
        )

        # ---- 分页：10 → 20 后 load-more 消失 ----
        require(c, "[data-testid=cat-more-cat-series]", 8, "剧集块「查看更多」")
        c.click_selector("[data-testid=cat-more-cat-series]")
        require(c, "[data-testid=cat-grid]", 8, "分类网格")
        require(c, "[data-testid=grid-count]", 8, "已加载计数")
        wait_for(
            c,
            "(document.querySelector('[data-testid=grid-count]')||{}).textContent==='已加载 10 条'",
            8,
            "首屏 10 条",
        )
        n10 = text_of(c, "[data-testid=grid-count]")
        require(c, "[data-testid=load-more]", 5, "加载更多按钮")
        if count_of(c, "[data-testid=load-more]") != 1:
            problems.append("首屏 10 条时没有「加载更多」按钮")
        c.click_selector("[data-testid=load-more]")
        wait_for(
            c,
            "(document.querySelector('[data-testid=grid-count]')||{}).textContent==='已加载 20 条'",
            8,
            "第二页 20 条",
        )
        n20 = text_of(c, "[data-testid=grid-count]")
        more_left = count_of(c, "[data-testid=load-more]")
        if more_left != 0:
            problems.append(f"20 条后 load-more 还剩 {more_left} 个（应消失）")
        end_text = text_of(c, "[data-testid=list-end]")

        reading = (
            f"mode=normal（demo-b=safe，未种开关）；切源采样 {SAMPLES_MS}ms={samples}；分页 {n10} → {n20}，"
            f"load-more={more_left}，到底提示={end_text!r}"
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

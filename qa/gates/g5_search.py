#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (C) 2026 流播 LunaBox contributors

"""G5 · 搜索门：范围三档 ↔ flow.searchScope、历史 22→20 去重置顶、综合合并卡「2 个来源」。

判据基线（上一任实测读数，2026-12-04）：
    single / multi / all 三档切换后与 localStorage['flow.searchScope'] 一致；
    历史写入 22 条（首尾同词）→ 界面只留 20 条、重复词去重后仍置顶；
    综合（all）首栏合并卡 badge = 「2 个来源」。

数据事实（src/fixtures/browse.ts）：
    可搜源 demo-a / demo-b（**demo-b = safe**，Kevin 裁决：成人内容默认开启、gray 源只在隐藏模式显示）；
    搜「示例剧集」两源都命中同名同 type 条目 → 合并卡；
    demo-b 缺 num%6==0 的 4 条，所以合并卡既有 2 来源也有 1 来源（断言存在 2 来源即可）。
    gray 源 demo-gray 在普通态不可见，不会进可搜集合 /合并卡。

夹具修正（2026-12-04 Neng 复检，只改 qa/**；2026-12-04 Kong 复改）：
    * **不再种 adult 开关**：设置里的成人开关已删除，demo-b 本身是 safe 源，
      storage_reset() 后直接跑即可 —— seed_adult() 已废弃（种了也会被 loadSettings 忽略）。
    * **multi 档要真勾两个源**：上一任把「勾第二个源」写在 all 档之后（mode 已是 all，整段被跳过），
      等于从没断言过；现在顺序改为 single → multi（逐个点缺的 peer，断言 peerIds.length===2）→ all。
    * **选择器先探到再用**：scope-* / grid-all 等一律 require()，探不到 → SKIP + DOM 片段，不崩门。
    * 读 storage 前先 settle()（等一次 rAF/50ms），避免点完就读到旧值。

TODO(selector)：本门依赖 Search.tsx 的 data-testid（scope-toggle / scope-single|multi|all /
scope-peer-<id> / hist-list / grid-all / card-badge），若改名需同步本脚本。
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from urllib.parse import quote
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from cdp import (  # noqa: E402
    CDP,
    CDPError,
    SelectorMissing,
    require,
    settle,
    storage_reset,
    text_of,
    wait_for,
)

GATE = "g5_search"
EXIT = {"PASS": 0, "FAIL": 1, "SKIP": 2}
SCOPE_KEY = "flow.searchScope"
HIST_KEY = "flow.searchHistory"
PEERS = ("demo-a", "demo-b")


def emit(state: str, reading: str) -> int:
    print(f"{state} {GATE} {' '.join(str(reading).split())}")
    return EXIT[state]


def ls_get(c: CDP, key: str):
    return c.eval(
        "(function(k){try{return localStorage.getItem(k);}catch(e){return null;}})(%s)"
        % json.dumps(key)
    )


def ls_json(c: CDP, key: str):
    raw = ls_get(c, key)
    if not isinstance(raw, str):
        return None
    try:
        return json.loads(raw)
    except ValueError:
        return "__NOT_JSON__"


def click_testid(c: CDP, testid: str, desc: str) -> None:
    """探到 → 点 → settle（rAF+50ms）再读，避免读到点击前的旧值。"""
    require(c, f"[data-testid={testid}]", 5, desc)
    c.click_selector(f"[data-testid={testid}]")
    settle(c, 60)


def open_scope(c: CDP) -> None:
    require(c, "[data-testid=scope-toggle]", 6, "范围按钮")
    if not c.eval("!!document.querySelector('[data-testid=scope-pop]')"):
        c.click_selector("[data-testid=scope-toggle]")
        require(c, "[data-testid=scope-pop]", 5, "范围弹层")
    settle(c, 60)


def main() -> int:
    ap = argparse.ArgumentParser(description="G5 搜索门")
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
        # 多源门不再种开关：demo-b 本身是 safe 源（成人开关已删除，gray 源只在隐藏模式可见）

        # ---- 1) 历史：22 条（首尾同词）→ 界面 20 条、去重置顶 ----
        hist = ["顶置词"] + ["词%02d" % i for i in range(1, 21)] + ["顶置词"]  # 22 条
        c.eval(
            "localStorage.setItem(%s, %s);"
            % (json.dumps(HIST_KEY), json.dumps(json.dumps(hist, ensure_ascii=False)))
        )
        c.navigate(a.base + "/search")
        require(c, "[data-testid=hist-list]", 6, "历史列表")
        require(c, "[data-testid=hist-list] .hist-chip", 6, "历史词条 chip")
        chips = c.eval(
            "Array.prototype.map.call("
            "document.querySelectorAll('[data-testid=hist-list] .hist-chip'),"
            "function(el){return (el.textContent||'').trim();})"
        )
        chip_list = list(chips) if isinstance(chips, list) else []
        stored_hist = ls_json(c, HIST_KEY)
        stored_n = len(stored_hist) if isinstance(stored_hist, list) else -1
        if len(chip_list) != 20:
            problems.append(f"历史界面 {len(chip_list)} 条（期望 20，写入 22）")
        if chip_list and chip_list[0] != "顶置词":
            problems.append(f"历史首条={chip_list[0]!r}（期望去重后仍置顶「顶置词」）")
        if stored_n != 20:
            problems.append(f"localStorage 历史={stored_n} 条（期望 20）")
        hist_count = text_of(c, "[data-testid=hist-count]")

        # ---- 2) 范围三档 ↔ flow.searchScope（multi 要真勾两个源） ----
        open_scope(c)
        mode_readings: list[str] = []

        # a) single：至少留一个源
        click_testid(c, "scope-single", "单源档")
        scope = ls_json(c, SCOPE_KEY)
        if not (isinstance(scope, dict) and scope.get("mode") == "single"
                and isinstance(scope.get("peerIds"), list) and len(scope["peerIds"]) >= 1):
            problems.append(
                f"single: storage={json.dumps(scope, ensure_ascii=False)}"
                "（期望 mode=single、peerIds≥1）"
            )
        mode_readings.append(
            f"single={json.dumps(scope, ensure_ascii=False)}「{text_of(c, '[data-testid=scope-label]')}」"
        )

        # b) multi：逐个点缺的 peer，直到 peerIds.length===2
        click_testid(c, "scope-multi", "多源档")
        for pid in PEERS:
            require(c, f"[data-testid=scope-peer-{pid}]", 5, f"{pid} 源开关")
            cur = ls_json(c, SCOPE_KEY)
            ids = cur.get("peerIds") if isinstance(cur, dict) else None
            if isinstance(ids, list) and pid in ids:
                continue
            click_testid(c, f"scope-peer-{pid}", f"勾选 {pid}")
        multi = ls_json(c, SCOPE_KEY)
        multi_ids = multi.get("peerIds") if isinstance(multi, dict) else None
        if not (isinstance(multi, dict) and multi.get("mode") == "multi"
                and isinstance(multi_ids, list) and len(multi_ids) == 2):
            problems.append(
                "multi 逐个勾源后 flow.searchScope=%s（期望 mode=multi 且 peerIds.length===2）"
                % json.dumps(multi, ensure_ascii=False)
            )
        mode_readings.append(
            f"multi={json.dumps(multi, ensure_ascii=False)}"
            f"「{text_of(c, '[data-testid=scope-label]')}」"
        )

        # c) all：peerIds 必须清空
        click_testid(c, "scope-all", "综合档")
        scope_all = ls_json(c, SCOPE_KEY)
        if scope_all != {"mode": "all", "peerIds": []}:
            problems.append(
                f"all: storage={json.dumps(scope_all, ensure_ascii=False)}（期望 mode=all、peerIds=[]）"
            )
        mode_readings.append(
            f"all={json.dumps(scope_all, ensure_ascii=False)}「{text_of(c, '[data-testid=scope-label]')}」"
        )
        click_testid(c, "scope-close", "关闭范围弹层")

        # ---- 3) 综合合并卡 badge = 「2 个来源」 ----
        c.navigate(a.base + "/search?q=" + quote("示例剧集"))
        require(c, "[data-testid=grid-all]", 10, "综合结果网格")
        require(c, "[data-testid=grid-all] .card", 10, "综合首栏合并卡")
        require(c, "[data-testid=grid-all] [data-testid=card-badge]", 8, "合并卡来源 badge")
        badges = c.eval(
            "Array.prototype.map.call("
            "document.querySelectorAll('[data-testid=grid-all] [data-testid=card-badge]'),"
            "function(el){return (el.textContent||'').trim();})"
        )
        badge_list = list(badges) if isinstance(badges, list) else []
        if "2 个来源" not in badge_list:
            problems.append(f"合并卡没有「2 个来源」badge，实际={badge_list[:5]!r}")
        count_all = text_of(c, "[data-testid=count-all]")

        reading = (
            f"历史 {len(hist)}→{len(chip_list)}（首条={chip_list[0] if chip_list else '—'}，计数={hist_count}）；"
            f"mode=normal（demo-b=safe，未种开关）；{' '.join(mode_readings)}；合并 badge={badge_list[:3]!r} {count_all}"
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

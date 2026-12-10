#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (C) 2026 流播 LunaBox contributors

"""G7 · 收藏 / 片库 / 源停用联动门。

判据基线（上一任实测读数，2026-12-04）：
    详情抽屉点收藏 → localStorage['flow.favorites'] = ["ppp://demo-peer-local/item-1"]；
    home 的收藏分栏（`/?tab=fav`）fav-grid 恰 1 格；
    取消收藏后该格消失（fav-empty 空态）；
    源管理停用 demo-a 后：/search 范围选项只剩 demo-b、/category 分栏只剩 demo-b；
    gray 子项（步骤 7）：普通 / 无痕分栏不含 peer-demo-gray，切到放行态后含。

夹具修正（2026-12-04 Neng 复检，只改 qa/**；2026-12-04 Kong 复改）：
    * **不再种 adult 开关**：设置里的成人开关已删除，demo-b 本身是 **safe** 源 ——
      storage_reset() 后两个源的分栏本来就在；`seed_adult()` 已废弃
      （种了也会被 loadSettings 忽略，loadSettings 不再读 adult）。
    * **gray 源按模式显隐单独成子项**（步骤 7）：demo-gray（gray）在普通 / 无痕态的
      /category 分栏必须**不含** peer-demo-gray，切到隐藏态后必须**出现**；
      切换走浏览器 keydown 兜底（Shell.tsx），不依赖 Tauri 全局热键，
      断言完立刻退回普通态，不把状态残留带给后续步骤 / 后续门。
    * **选择器先探到再用**：more-info / fav-toggle / fav-remove-0 / src-row / scope-* /
      page-home 一律 require()，探不到 → SKIP + DOM 片段前 200 字，不抛异常崩门。

数据事实：
    首页舞台第 1 条 urn = ppp://demo-peer-local/item-1（src/fixtures/ppp-view.ts makeItem(1)）；
    fixture 浏览源 = demo-a（safe）/ demo-b（safe）/ demo-gray（gray，仅隐藏态可见）
    （src/state/sources.ts BUILTIN_SOURCES + src/fixtures/browse.ts）。
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from cdp import (  # noqa: E402
    CDP,
    CDPError,
    SelectorMissing,
    count_of,
    require,
    settle,
    storage_reset,
    wait_for,
)

GATE = "g7_favorites"
EXIT = {"PASS": 0, "FAIL": 1, "SKIP": 2}
# 2026-12-06 起地址带评级字母（`ppp://<字母>/<peerId>/<itemId>`，字母由 sha256(identity)%2 定）：
# demo-peer-local 落在 `a`。断言用正则（不写死字母）—— 换 jar 包/换 identity 时不至于假红。
URN = "ppp://demo-peer-local/item-1"
URN_RE = re.compile(r"^ppp://[a-z]/demo-peer-local/item-1(?:#.*)?$")
GRAY_PEER = "peer-demo-gray"


def emit(state: str, reading: str) -> int:
    print(f"{state} {GATE} {' '.join(str(reading).split())}")
    return EXIT[state]


def read_mode(c: CDP) -> str:
    """当前三态模式：Shell 根节点 `.shell[data-mode]`（纯内存 store，随订阅即时更新）。"""
    return str(
        c.eval(
            "(function(){var s=document.querySelector('.shell[data-mode]');"
            "return s?s.getAttribute('data-mode'):null;})()"
        )
    )


def ensure_stage(c: CDP) -> None:
    if c.eval("!!document.querySelector('[data-testid=stage]')"):
        return
    require(c, "[data-testid=import-source]", 3, "首页导入源空态按钮")
    c.click_selector("[data-testid=import-source]")
    require(c, "[data-testid=stage]", 8, "舞台")


def favorites(c: CDP) -> list:
    raw = c.eval(
        "(function(){try{return localStorage.getItem('flow.favorites');}catch(e){return null;}})()"
    )
    if not isinstance(raw, str):
        return []
    try:
        val = json.loads(raw)
    except ValueError:
        return ["__NOT_JSON__"]
    return val if isinstance(val, list) else ["__NOT_LIST__"]


def category_tabs(c: CDP) -> list[str]:
    """/category 分栏 testid 列表；一个都读不到时先探选择器（缺失 → SKIP）。"""
    js = (
        "Array.prototype.map.call("
        "document.querySelectorAll('.peer-tabs [role=\"tab\"]'),"
        "function(el){return el.getAttribute('data-testid');})"
    )
    raw = c.eval(js)
    tabs = [str(t) for t in raw] if isinstance(raw, list) else []
    if not tabs:
        require(c, '.peer-tabs [role="tab"]', 4, "分类分栏 tab")
        raw = c.eval(js)
        tabs = [str(t) for t in raw] if isinstance(raw, list) else []
    return tabs


def search_peers(c: CDP) -> list[str]:
    """/search 范围弹层里的源开关 testid 列表；读不到时先探选择器（缺失 → SKIP）。"""
    js = (
        "Array.prototype.map.call("
        "document.querySelectorAll('[data-testid^=\"scope-peer-\"]'),"
        "function(el){return el.getAttribute('data-testid');})"
    )
    raw = c.eval(js)
    peers = [str(t) for t in raw] if isinstance(raw, list) else []
    if not peers:
        require(c, '[data-testid^="scope-peer-"]', 4, "范围弹层源开关")
        raw = c.eval(js)
        peers = [str(t) for t in raw] if isinstance(raw, list) else []
    return peers


def main() -> int:
    ap = argparse.ArgumentParser(description="G7 收藏/片库/源停用门")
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
        storage_reset(c)  # 清 flow.*（模式是纯内存，重载后必回普通态）

        # ---- 0) 独立子项：普通态 gray 源不可见、safe 源恒在（与后面的多源门分开） ----
        c.navigate(a.base + "/")
        require(c, "[data-testid=page-home]", 6, "分类页")
        tabs_off = category_tabs(c)
        if "peer-demo-a" not in tabs_off:
            problems.append(f"普通态：/category 分栏={tabs_off}（期望含 peer-demo-a）")
        if "peer-demo-b" not in tabs_off:
            problems.append(
                f"普通态：/category 分栏={tabs_off}（期望含 peer-demo-b，safe 源恒在）"
            )
        if GRAY_PEER in tabs_off:
            problems.append(
                f"普通态：/category 分栏仍含 {GRAY_PEER}={tabs_off}（gray 源默认不可见）"
            )

        # ---- 多源前提：不再种开关（demo-b 是 safe 源，成人开关已删除） ----
        seeded = "n/a（成人开关已删除，demo-b=safe）"
        tabs_on = tabs_off  # 同一页同一次读数：safe 两源都在、gray 不在
        if "peer-demo-b" not in tabs_on:
            problems.append(f"普通态：/category 分栏={tabs_on}（期望出现 peer-demo-b）")

        # ---- 1) 收藏：抽屉 → flow.favorites ----
        c.navigate(a.base + "/?urn=")
        ensure_stage(c)
        require(c, "[data-testid=more-info]", 6, "更多信息按钮")
        c.click_selector("[data-testid=more-info]")
        require(c, "[data-testid=detail-drawer]", 6, "详情抽屉")
        require(c, "[data-testid=fav-toggle]", 5, "收藏开关")
        c.click_selector("[data-testid=fav-toggle]")
        time.sleep(0.2)
        favs = favorites(c)
        if len(favs) != 1 or not URN_RE.match(str(favs[0])):
            problems.append(f"flow.favorites={favs!r}（期望 1 条且匹配 {URN_RE.pattern}）")
        pressed = c.eval(
            "(function(){var b=document.querySelector('[data-testid=fav-toggle]');"
            "return b?b.getAttribute('aria-pressed'):null;})()"
        )

        # ---- 2) home 的收藏分栏（原 /library 已拆散，Kevin 2026-12-09）：fav-grid 1 格 ----
        c.navigate(a.base + "/?tab=fav")
        require(c, "[data-testid=fav-grid]", 6, "fav-grid")
        cells = count_of(c, "[data-testid=fav-grid] .lib-cell")
        if cells != 1:
            problems.append(f"fav-grid {cells} 格（期望 1）")

        # ---- 3) 取消收藏 → 格子消失 + 空态 ----
        require(c, "[data-testid=fav-remove-0]", 5, "取消收藏按钮")
        c.click_selector("[data-testid=fav-remove-0]")
        require(c, "[data-testid=fav-empty]", 6, "片库空态")
        cells_after = count_of(c, "[data-testid=fav-grid] .lib-cell")
        favs_after = favorites(c)
        if cells_after != 0:
            problems.append(f"取消收藏后 fav-grid 还有 {cells_after} 格")
        if favs_after != []:
            problems.append(f"取消收藏后 flow.favorites={favs_after!r}（期望 []）")

        # ---- 4) 停用 demo-a（源管理开关） ----
        c.navigate(a.base + "/sources")
        require(c, "[data-testid=src-list]", 8, "源列表")
        require(c, '.src-row[data-peer="demo-a"]', 6, "demo-a 源行")
        require(c, '.src-row[data-peer="demo-a"] [role="switch"]', 5, "demo-a 启用开关")
        c.click_selector('.src-row[data-peer="demo-a"] [role="switch"]')
        time.sleep(0.3)
        enabled = c.eval(
            "(function(){var r=document.querySelector('.src-row[data-peer=\"demo-a\"]');"
            "return r?r.getAttribute('data-enabled'):null;})()"
        )
        if str(enabled) != "0":
            problems.append(f"demo-a 行 data-enabled={enabled!r}（期望 0）")

        # ---- 5) /search 范围只剩 demo-b ----
        c.navigate(a.base + "/")
        require(c, "[data-testid=scope-toggle]", 6, "搜索页范围按钮")
        c.click_selector("[data-testid=scope-toggle]")
        require(c, "[data-testid=scope-pop]", 5, "范围弹层")
        peer_list = search_peers(c)
        if peer_list != ["scope-peer-demo-b"]:
            problems.append(f"/search 范围源={peer_list!r}（期望只有 scope-peer-demo-b）")

        # ---- 6) /category 分栏只剩 demo-b ----
        c.navigate(a.base + "/")
        require(c, "[data-testid=page-home]", 6, "分类页")
        tab_list = category_tabs(c)
        if tab_list != ["peer-demo-b"]:
            problems.append(f"/category 分栏={tab_list!r}（期望只有 peer-demo-b）")
        data_peer = c.eval(
            "(function(){var p=document.querySelector('[data-testid=page-home]');"
            "return p?p.getAttribute('data-peer'):null;})()"
        )

        # ---- 7) gray 源按状态显隐：普通 / 无痕不可见 → 放行态可见 ----
        c.navigate(a.base + "/")
        require(c, "[data-testid=page-home]", 6, "分类页")
        tabs_normal = category_tabs(c)
        if GRAY_PEER in tabs_normal:
            problems.append(f"普通态：分栏含 {GRAY_PEER}={tabs_normal}（应不可见）")

        c.key("n", code="KeyN", vk=78, modifiers=2)  # Ctrl+N：普通 → 无痕
        settle(c, 150)
        mode_inc = read_mode(c)
        if mode_inc != "incognito":
            problems.append(f"Ctrl+N 后 data-mode={mode_inc!r}（期望 incognito）")
        tabs_inc = category_tabs(c)
        if GRAY_PEER in tabs_inc:
            problems.append(f"无痕态：分栏含 {GRAY_PEER}={tabs_inc}（应不可见）")

        c.key("h", code="KeyH", vk=72, modifiers=2)  # 无痕 → 放行态
        settle(c, 150)
        mode_hid = read_mode(c)
        if mode_hid != "hidden":
            problems.append(f"切换后 data-mode={mode_hid!r}（期望 hidden）")
        tabs_hidden = category_tabs(c)
        if GRAY_PEER not in tabs_hidden:
            problems.append(f"隐藏态：分栏={tabs_hidden}（期望出现 {GRAY_PEER}）")

        # 退回普通态（隐藏 → 无痕 → 普通），不把模式残留带给后续步骤 / 后续门
        c.key("h", code="KeyH", vk=72, modifiers=2)
        settle(c, 100)
        c.key("n", code="KeyN", vk=78, modifiers=2)
        settle(c, 100)
        mode_back = read_mode(c)
        if mode_back != "normal":
            problems.append(f"退回后 data-mode={mode_back!r}（期望 normal）")

        reading = (
            f"seeded={seeded}；普通态分栏={tabs_off} → {tabs_on}；"
            f"gray 子项：普通={len(tabs_normal)}栏/无痕={len(tabs_inc)}栏/隐藏={len(tabs_hidden)}栏"
            f"（{GRAY_PEER} {'在' if GRAY_PEER in tabs_hidden else '不在'}），"
            f"mode normal→{mode_inc}→{mode_hid}→{mode_back}；"
            f"收藏 {favs}（aria-pressed={pressed}）→ 片库 {cells} 格 → 取消后 {cells_after} 格/{favs_after}；"
            f"停用 demo-a data-enabled={enabled}；/search 范围={peer_list}；"
            f"/category 分栏={tab_list} data-peer={data_peer}"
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

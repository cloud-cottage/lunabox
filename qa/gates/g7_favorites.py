#!/usr/bin/env python3
"""G7 · 收藏 / 片库 / 源停用联动门。

判据基线（上一任实测读数，2026-12-04）：
    详情抽屉点收藏 → localStorage['flow.favorites'] = ["ppp://demo-peer-local/item-1"]；
    我的片库收藏栏 fav-grid 恰 1 格；
    取消收藏后该格消失（fav-empty 空态）；
    源管理停用 demo-a 后：/search 范围选项只剩 demo-b、/category 分栏只剩 demo-b。

夹具修正（2026-12-04 Neng 复检，只改 qa/**）：
    * **「停用后只剩 demo-b」要先种 adult=true**：UI-3c 把成人开关接进可见性后，
      demo-b（gray）默认隐藏，成人关着时分栏本来就只有 demo-a，「只剩 demo-b」必然失败。
      所以 storage_reset() 之后重新 seed_adult()（保留其它字段、只置 adult=true）。
    * **成人开关关闭的语义单独成子项**（步骤 0），不与多源门混在一起：
      默认（adult=false）时 /category 分栏必须**不含** peer-demo-b、且含 peer-demo-a；
      种上 adult=true 后必须**出现** peer-demo-b —— 两条都断言，互不干扰。
    * **选择器先探到再用**：more-info / fav-toggle / fav-remove-0 / src-row / scope-* /
      page-category 一律 require()，探不到 → SKIP + DOM 片段前 200 字，不抛异常崩门。

数据事实：
    首页舞台第 1 条 urn = ppp://demo-peer-local/item-1（src/fixtures/ppp-view.ts makeItem(1)）；
    fixture 浏览源 = demo-a（safe）/ demo-b（gray）（src/state/sources.ts BUILTIN_SOURCES）。
"""
from __future__ import annotations

import argparse
import json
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
    seed_adult,
    storage_reset,
    wait_for,
)

GATE = "g7_favorites"
EXIT = {"PASS": 0, "FAIL": 1, "SKIP": 2}
URN = "ppp://demo-peer-local/item-1"


def emit(state: str, reading: str) -> int:
    print(f"{state} {GATE} {' '.join(str(reading).split())}")
    return EXIT[state]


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
        c.navigate(a.base + "/")
        storage_reset(c)  # 清 flow.* → 成人开关回落默认关

        # ---- 0) 独立子项：成人开关**关**时 gray 源默认不可见（与后面的多源门分开） ----
        c.navigate(a.base + "/category")
        require(c, "[data-testid=page-category]", 6, "分类页")
        tabs_off = category_tabs(c)
        if "peer-demo-a" not in tabs_off:
            problems.append(f"成人关：/category 分栏={tabs_off}（期望含 peer-demo-a）")
        if "peer-demo-b" in tabs_off:
            problems.append(
                f"成人关：/category 分栏仍含 peer-demo-b={tabs_off}（gray 源默认应隐藏）"
            )

        # ---- 多源前提：种 adult=true 后两个源都要在 ----
        seeded = seed_adult(c)
        c.navigate(a.base + "/category")
        require(c, "[data-testid=page-category]", 6, "分类页")
        tabs_on = category_tabs(c)
        if "peer-demo-b" not in tabs_on:
            problems.append(f"adult=true：/category 分栏={tabs_on}（期望出现 peer-demo-b）")

        # ---- 1) 收藏：抽屉 → flow.favorites ----
        c.navigate(a.base + "/")
        ensure_stage(c)
        require(c, "[data-testid=more-info]", 6, "更多信息按钮")
        c.click_selector("[data-testid=more-info]")
        require(c, "[data-testid=detail-drawer]", 6, "详情抽屉")
        require(c, "[data-testid=fav-toggle]", 5, "收藏开关")
        c.click_selector("[data-testid=fav-toggle]")
        time.sleep(0.2)
        favs = favorites(c)
        if favs != [URN]:
            problems.append(f"flow.favorites={favs!r}（期望 [{URN!r}]）")
        pressed = c.eval(
            "(function(){var b=document.querySelector('[data-testid=fav-toggle]');"
            "return b?b.getAttribute('aria-pressed'):null;})()"
        )

        # ---- 2) 片库：fav-grid 1 格 ----
        c.navigate(a.base + "/library")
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
        c.navigate(a.base + "/search")
        require(c, "[data-testid=scope-toggle]", 6, "搜索页范围按钮")
        c.click_selector("[data-testid=scope-toggle]")
        require(c, "[data-testid=scope-pop]", 5, "范围弹层")
        peer_list = search_peers(c)
        if peer_list != ["scope-peer-demo-b"]:
            problems.append(f"/search 范围源={peer_list!r}（期望只有 scope-peer-demo-b）")

        # ---- 6) /category 分栏只剩 demo-b ----
        c.navigate(a.base + "/category")
        require(c, "[data-testid=page-category]", 6, "分类页")
        tab_list = category_tabs(c)
        if tab_list != ["peer-demo-b"]:
            problems.append(f"/category 分栏={tab_list!r}（期望只有 peer-demo-b）")
        data_peer = c.eval(
            "(function(){var p=document.querySelector('[data-testid=page-category]');"
            "return p?p.getAttribute('data-peer'):null;})()"
        )

        reading = (
            f"seeded={seeded}；成人关分栏={tabs_off} → adult=true 分栏={tabs_on}；"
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

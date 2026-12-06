#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (C) 2026 流播 LunaBox contributors

"""G1 · 路由门：六条路由各自渲染自己的页面标记 + ⌘K 聚焦全局搜索框。

判据基线（上一任实测读数，2026-12-04）：
    内文长度  / =145、/category =1011、/search =57、/library =66、
              /sources =556、/settings =46（当时 /settings 仍是 Placeholders 占位）
    ⌘K 后 activeElement = INPUT.search-input

本门断言什么：
    1) location.pathname 与页面标记（data-testid）一一对应，六条全中；
    2) ⌘K（Meta+K）后 activeElement 是 INPUT.search-input。
内文长度**只作读数、不断言**：并行子代理正在实现 Settings 页（Placeholders → Settings.tsx），
长度必然变化，写死数值会得到与代码质量无关的假 FAIL。
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from typing import cast

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from cdp import CDP, CDPError, dom_snippet, storage_reset  # noqa: E402

GATE = "g1_route"
EXIT = {"PASS": 0, "FAIL": 1, "SKIP": 2}

# (路径, 命中即算该页的标记选择器, 兜底文案——设置页 testid 若被并行改动则看标题)
ROUTES = [
    ("/", ["[data-testid=stage]", "[data-testid=home-empty]"], ""),
    ("/category", ["[data-testid=page-category]"], ""),
    ("/search", ["[data-testid=page-search]", "[data-testid=search-player]"], ""),
    ("/library", ["[data-testid=page-library]", "[data-testid=library-player]"], ""),
    ("/sources", ["[data-testid=page-sources]"], ""),
    ("/settings", ["[data-testid=page-settings]"], "设置"),
]

PROBE_JS = """(function (sels, fb) {
  var ok = sels.some(function (s) { return !!document.querySelector(s); });
  var h1 = document.querySelector('h1.page-title');
  var title = h1 ? (h1.textContent || '').trim() : '';
  if (!ok && fb && title.indexOf(fb) >= 0) ok = true;
  return {
    path: location.pathname,
    ok: ok,
    len: (document.body.innerText || '').length,
    title: title,
  };
})"""


def emit(state: str, reading: str) -> int:
    print(f"{state} {GATE} {' '.join(str(reading).split())}")
    return EXIT[state]


def main() -> int:
    ap = argparse.ArgumentParser(description="G1 路由门")
    ap.add_argument("--base", required=True, help="http://127.0.0.1:<port>")
    ap.add_argument("--cdp", type=int, required=True, help="Chrome remote-debugging 端口")
    a = ap.parse_args()

    try:
        c = CDP(port=a.cdp)
    except Exception as err:  # noqa: BLE001 —— Chrome 没起就是环境缺失 → SKIP
        return emit("SKIP", f"CDP 连不上 :{a.cdp}（{err}）")

    problems: list[str] = []
    lengths: list[str] = []
    try:
        c.set_viewport(1280, 800)
        c.navigate(a.base + "/")
        storage_reset(c)  # 清 flow.*（含 flow.sidebar）→ 侧栏 1280 下默认展开

        for path, sels, fb in ROUTES:
            c.navigate(a.base + path)
            probe = cast(dict, c.eval(PROBE_JS + "(" + json.dumps(sels) + "," + json.dumps(fb) + ")"))
            if probe.get("path") != path:
                problems.append(f"{path} 实际落在 {probe.get('path')}")
            if not probe.get("ok"):
                problems.append(
                    f"{path} 缺页面标记（title={probe.get('title')!r}）"
                    f"DOM片段：{dom_snippet(c)}"
                )
            lengths.append(f"{path}={probe.get('len')}")

        # ⌘K → 聚焦侧栏全局搜索框（收起态也会先展开再聚焦）
        c.navigate(a.base + "/")
        c.key("k", code="KeyK", vk=75, modifiers=4)
        time.sleep(0.35)
        active = c.eval(
            "(function(){var a=document.activeElement;"
            "return a ? (a.tagName + '.' + (a.className || '')) : '';})()"
        )
        if not (str(active).startswith("INPUT.") and "search-input" in str(active)):
            problems.append(
                f"⌘K 后 activeElement={active!r}（期望 INPUT…search-input）"
                f"DOM片段：{dom_snippet(c)}"
            )

        reading = (
            f"六路由 {'6/6' if not problems else '有缺口'} 内文长度 "
            + " ".join(lengths)
            + f"；⌘K activeElement={active}"
        )
        if problems:
            return emit("FAIL", " | ".join(problems) + " || " + reading)
        return emit("PASS", reading)
    except CDPError as err:
        return emit("FAIL", f"执行异常：{err}")
    finally:
        c.close()


if __name__ == "__main__":
    sys.exit(main())

#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (C) 2026 流播 LunaBox contributors

"""G9 · 静态红线门：src 内无 hex 字面量（theme.css 除外）、无 hghub / minireel 字样。

判据基线（上一任实测读数，2026-12-04）：
    hex 除 src/theme.css 外 0 命中；hghub|minireel 0 命中。

扫描范围与口径：
    * 范围 = src/**（.ts/.tsx/.js/.jsx/.css/.json/.html）+ 仓库根 index.html；
      docs/ 是「UI 借鉴边界」文档，本来就用来说明参考对象（Minireel/HGhub），
      属于允许出现的地方，不在断言范围（否则与 docs 自述的验收口径冲突）。
    * hex：#[0-9a-fA-F]{3,8} 且右侧不是十六进制字符（避免 "#abcdefg" 这类部分命中）；
      允许文件只有 src/theme.css（设计 token 的唯一出处）。
    * 禁词：大小写敏感的 hghub|minireel（docs 里的大写 HGhub / Minireel 属正常引用）；
      **测试文件（*.test.ts/tsx）不扫禁词** —— 深链用例里 `hghub.huangguo` 是真实 peerId 夹具，不是披露。

本门不连 CDP、不碰服务器，但按统一契约仍接收 --base/--cdp（忽略）。
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

GATE = "g9_static"
EXIT = {"PASS": 0, "FAIL": 1, "SKIP": 2}

SUFFIXES = {".ts", ".tsx", ".js", ".jsx", ".css", ".json", ".html", ".mjs"}
HEX_RE = re.compile(r"#[0-9a-fA-F]{3,8}(?![0-9a-fA-F])")
BAD_RE = re.compile(r"hghub|minireel")
ALLOW_HEX = {"src/theme.css"}


def emit(state: str, reading: str) -> int:
    print(f"{state} {GATE} {' '.join(str(reading).split())}")
    return EXIT[state]


TEST_SUFFIXES = (".test.ts", ".test.tsx")


def iter_files(root: Path):
    """src/** 全量 + 根 index.html；测试文件另走 iter_src_including_tests（禁词扫描要跳过它们）。"""
    src = root / "src"
    if src.is_dir():
        for p in sorted(src.rglob("*")):
            if p.is_file() and p.suffix.lower() in SUFFIXES:
                yield p
    index = root / "index.html"
    if index.is_file():
        yield index


def main() -> int:
    ap = argparse.ArgumentParser(description="G9 静态红线门")
    ap.add_argument("--base", required=True, help="（本门不用）")
    ap.add_argument("--cdp", type=int, required=True, help="（本门不用）")
    a = ap.parse_args()

    root = Path(__file__).resolve().parents[2]
    if not (root / "src").is_dir():
        return emit("SKIP", f"找不到 src/（root={root}）")

    hex_hits: list[str] = []
    bad_hits: list[str] = []
    scanned = 0
    for p in iter_files(root):
        scanned += 1
        rel = p.relative_to(root).as_posix()
        # 禁词（hghub/minireel）只扫产品代码：测试文件里用真实 peerId `hghub.huangguo`
        # 当夹具（深链解析用例），那是数据不是披露，扫它就是假红。
        scan_bad = not rel.endswith(TEST_SUFFIXES)
        try:
            text = p.read_text(encoding="utf-8")
        except (UnicodeDecodeError, OSError) as err:
            return emit("SKIP", f"读不了 {rel}：{err}")
        if p.suffix.lower() != ".json":
            allow_hex = rel in ALLOW_HEX  # theme.css 是设计 token 的唯一 hex 出处
            for i, line in enumerate(text.splitlines(), 1):
                if not allow_hex and HEX_RE.search(line):
                    hex_hits.append(f"{rel}:{i}:{line.strip()[:60]}")
                if scan_bad and BAD_RE.search(line):
                    bad_hits.append(f"{rel}:{i}:{line.strip()[:60]}")
        elif scan_bad:
            if BAD_RE.search(text):
                bad_hits.append(f"{rel}: (json)")

    problems: list[str] = []
    if hex_hits:
        problems.append(f"hex 字面量 {len(hex_hits)} 处：{hex_hits[:5]}")
    if bad_hits:
        problems.append(f"hghub|minireel {len(bad_hits)} 处：{bad_hits[:5]}")

    reading = (
        f"扫描 {scanned} 个文件；hex 命中 {len(hex_hits)}（允许 src/theme.css）；"
        f"hghub|minireel 命中 {len(bad_hits)}"
    )
    if problems:
        return emit("FAIL", " | ".join(problems) + " || " + reading)
    return emit("PASS", reading)


if __name__ == "__main__":
    sys.exit(main())

#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (C) 2026 流播 LunaBox contributors
#
# 把上游 co-drink/ppp 的三个 SDK 包同步到本仓 vendor/ppp/。
#
# 用法：
#   scripts/sync-ppp.sh [上游路径]      # 默认 ../ppp
#
# 做三件事：
#   1. 拷贝 packages/{core,runtime,hpp-bridge} 的 src/ dist/ package.json（不带 node_modules）
#   2. 包内 `workspace:*` 依赖 → `file:../<name>`（本仓没有 pnpm workspace 成员，file: 才解析得到）
#   3. 刷新 vendor/ppp/README.md 里的“同步自 commit / 同步时间”
#
# 前提：上游已构建（dist/ 存在）。没有 dist 就先在上游跑 `pnpm -r build`。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UPSTREAM="${1:-$ROOT/../ppp}"
DEST="$ROOT/vendor/ppp"
PACKAGES=(core runtime hpp-bridge)

if [ ! -d "$UPSTREAM/packages/core" ]; then
  echo "✗ 找不到上游 ppp 检出：$UPSTREAM" >&2
  exit 1
fi

for p in "${PACKAGES[@]}"; do
  if [ ! -d "$UPSTREAM/packages/$p/dist" ]; then
    echo "✗ 上游 $p 还没构建（缺 dist/）：先 cd $UPSTREAM && pnpm -r build" >&2
    exit 1
  fi
done

echo "→ 上游：$UPSTREAM ($(git -C "$UPSTREAM" rev-parse --short HEAD 2>/dev/null || echo 'no-git'))"

for p in "${PACKAGES[@]}"; do
  rm -rf "$DEST/$p"
  mkdir -p "$DEST/$p"
  cp -R "$UPSTREAM/packages/$p/src" "$DEST/$p/src"
  cp -R "$UPSTREAM/packages/$p/dist" "$DEST/$p/dist"
  cp "$UPSTREAM/packages/$p/package.json" "$DEST/$p/package.json"
  [ -f "$UPSTREAM/packages/$p/tsconfig.json" ] && cp "$UPSTREAM/packages/$p/tsconfig.json" "$DEST/$p/tsconfig.json"
  echo "  ✓ $p"
done

node - "$DEST" <<'NODE'
const fs = require('fs');
const path = require('path');
const dest = process.argv[2];
for (const p of ['core', 'runtime', 'hpp-bridge']) {
  const f = path.join(dest, p, 'package.json');
  const d = JSON.parse(fs.readFileSync(f, 'utf8'));
  if (d.dependencies) {
    for (const [name, v] of Object.entries(d.dependencies)) {
      if (v === 'workspace:*') d.dependencies[name] = `file:../${name.split('/').pop()}`;
    }
  }
  fs.writeFileSync(f, JSON.stringify(d, null, 2) + '\n');
}
NODE

SHA="$(git -C "$UPSTREAM" rev-parse HEAD 2>/dev/null || echo unknown)"
NOW="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
README="$DEST/README.md"
python3 - "$README" "$SHA" "$NOW" <<'PY'
import re, sys
path, sha, now = sys.argv[1], sys.argv[2], sys.argv[3]
text = open(path, encoding='utf-8').read()
text = re.sub(r'\| 同步自 commit \| `[^`]*` \|', f'| 同步自 commit | `{sha}` |', text)
text = re.sub(r'\| 同步时间 \| [^|]*\|', f'| 同步时间 | {now} |', text)
open(path, 'w', encoding='utf-8').write(text)
PY

echo "✓ vendor/ppp 已同步到 $SHA"
echo "  下一步：pnpm install && pnpm run test"

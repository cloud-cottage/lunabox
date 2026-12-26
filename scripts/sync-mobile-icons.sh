#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (C) 2026 流播 LunaBox contributors
#
# 把 `src-tauri/icons/{android,ios}` 里**本仓自己的图标**同步进 `tauri android init` /
# `tauri ios init` 生成的原生工程。
#
# 为什么需要这一步：`tauri init` 生成的是**模板默认图标**（Tauri 的占位 logo），
# `pnpm tauri icon` 只会写 `src-tauri/icons/{android,ios}`，不会回头改已生成的 `gen/` ——
# 于是 APK / IPA 装出来是一张占位的 T 字图标（Kevin 2026-12-09 报）。
#
# 用法：`bash scripts/sync-mobile-icons.sh`（gen/android 或 gen/apple 存在才处理对应端；
# 两个都不存在时是空操作，exit 0）。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

SRC_ANDROID="src-tauri/icons/android"
SRC_IOS="src-tauri/icons/ios"
GEN_ANDROID="src-tauri/gen/android/app/src/main/res"
GEN_APPLE="src-tauri/gen/apple"

did=0

# ── Android：mipmap-*（含 anydpi-v26 自适应图标）+ values/ic_launcher_background.xml ──
if [ -d "$GEN_ANDROID" ] && [ -d "$SRC_ANDROID" ]; then
  for d in "$SRC_ANDROID"/*/; do
    name="$(basename "$d")"
    mkdir -p "$GEN_ANDROID/$name"
    cp -f "$d"* "$GEN_ANDROID/$name/"
  done
  # 模板残留的矢量占位图（`drawable*/ic_launcher_*`）：已被 mipmap PNG + anydpi 取代，
  # 留着会让部分启动器仍取到模板前景。
  rm -f "$GEN_ANDROID/drawable/ic_launcher_background.xml" \
        "$GEN_ANDROID/drawable-v24/ic_launcher_foreground.xml"
  rmdir "$GEN_ANDROID/drawable-v24" 2>/dev/null || true
  echo "android 图标已同步 → ${GEN_ANDROID}（$(ls "$SRC_ANDROID" | tr '\n' ' ')）"
  did=1
else
  echo "跳过 android：缺 $GEN_ANDROID 或 $SRC_ANDROID"
fi

# ── iOS：AppIcon.appiconset 里的文件名与 `icons/ios/` 完全同名（模板 Contents.json 如此）──
if [ -d "$GEN_APPLE" ] && [ -d "$SRC_IOS" ]; then
  # 生成工程里可能有一个或多个 AppIcon.appiconset
  found=0
  while IFS= read -r dir; do
    [ -n "$dir" ] || continue
    cp -f "$SRC_IOS"/*.png "$dir"/
    found=$((found + 1))
  done < <(find "$GEN_APPLE" -type d -name 'AppIcon.appiconset' 2>/dev/null)
  if [ "$found" -eq 0 ]; then
    echo "警告：$GEN_APPLE 下没找到 AppIcon.appiconset，iOS 图标未同步" >&2
    exit 1
  fi
  echo "ios 图标已同步 → $found 个 AppIcon.appiconset"
  did=1
else
  echo "跳过 ios：缺 $GEN_APPLE 或 $SRC_IOS"
fi

[ "$did" -eq 1 ] || echo "（两端的 gen 目录都不存在：先跑 tauri android/ios init）"

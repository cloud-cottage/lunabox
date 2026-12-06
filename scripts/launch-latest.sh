#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (C) 2026 流播 LunaBox contributors

# 启动 LunaBox 最新构建。
#   ./launch-latest.sh            → 直接启动现有最新产物
#   ./launch-latest.sh --build    → 先打包再启动（保证就是最新代码）
# 面板（ctrl）按 mode=dev 调起本脚本：按钮点下去总是最新版本，不会误开陈旧副本。
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP="$ROOT/src-tauri/target/release/bundle/macos/LunaBox.app"
LOG="$ROOT/.qa/launch-latest.log"
mkdir -p "$ROOT/.qa"
export PATH="$HOME/.cargo/bin:$PATH"

say() { printf '[%s] %s\n' "$(date +%H:%M:%S)" "$*" >>"$LOG"; }

if [ "${1:-}" = "--build" ]; then
  say "打包开始（pnpm tauri build）"
  if ! ( cd "$ROOT" && pnpm tauri build >>"$LOG" 2>&1 ); then
    say "打包失败，详见 $LOG"
    osascript -e 'display notification "打包失败，详见 .qa/launch-latest.log" with title "流播 LunaBox"' >/dev/null 2>&1 || true
    exit 1
  fi
  say "打包完成"
fi

if [ ! -d "$APP" ]; then
  say "未找到构建产物：${APP}（先跑一次 ./scripts/launch-latest.sh --build）"
  exit 1
fi

VER="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP/Contents/Info.plist" 2>/dev/null || echo '?')"
BUILT="$(stat -f '%Sm' -t '%Y-%m-%d %H:%M' "$APP" 2>/dev/null || echo '?')"

# 先收掉旧进程，避免「开了但显示的是上一个实例」
pkill -f "LunaBox.app/Contents/MacOS/flowplayer" >/dev/null 2>&1 || true
sleep 0.6
open -a "$APP"
say "已启动 ${APP}（v${VER}，产物时间 ${BUILT}）"
osascript -e "display notification \"v$VER · $BUILT\" with title \"流播 LunaBox 已启动\"" >/dev/null 2>&1 || true

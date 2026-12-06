#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (C) 2026 流播 LunaBox contributors

# qa/run-all.sh — 自起 vite + headless Chrome，逐门跑 9 道 gate，打汇总表，按精确 PID 收尾清理。
#
# 用法：
#   bash qa/run-all.sh                      # 默认 --port 5304 --cdp 9344
#   bash qa/run-all.sh --port 5305 --cdp 9345
#
# 退出码：0 = 九门全 PASS（SKIP 不算失败）；1 = 有 FAIL / 起不来 / 清理不干净。
# 输出：每个 gate 一行 `PASS|FAIL|SKIP <gate> <读数>`，末尾汇总表 + 清理断言。
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT=5304
CDP=9344
BASE=""
VITE_PID=""
CHROME_PID=""
CLEANED=0
STARTED=0

usage() {
  sed -n '2,8p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

while [ $# -gt 0 ]; do
  case "$1" in
    --port) PORT="${2:?--port 需要值}"; shift 2 ;;
    --cdp)  CDP="${2:?--cdp 需要值}";  shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知参数：$1" >&2; usage; exit 2 ;;
  esac
done
BASE="http://127.0.0.1:${PORT}"

GATES=(g1_route g2_keys g3_fade g4_drawer g5_search g6_source_switch g7_favorites g8_overflow g9_static)
LOG_DIR="$ROOT/qa/.logs"
# 每个 --cdp 一份 profile：qa/.chrome 若被别的实例（哪怕调试口不同）占着，
# SingletonLock 会让 Chrome 直接 abort —— 上一任就死在这儿（Failed to create ProcessSingleton）。
CHROME_PROFILE="$ROOT/qa/.chrome-${CDP}"
mkdir -p "$LOG_DIR" "$CHROME_PROFILE"

# ---------- 起进程：独立进程组（便于按 PID 精确 kill 整组） ----------
spawn_bg() { # <logfile> <cmd...>
  local log="$1"; shift
  python3 -c 'import os,sys; os.setpgrp(); os.execvp(sys.argv[1], sys.argv[1:])' \
    "$@" >"$log" 2>&1 &
  echo $!
}

wait_http() { # <url> <超时秒>
  local url="$1" deadline now
  deadline=$(( $(date +%s) + $2 ))
  while [ "$(date +%s)" -lt "$deadline" ]; do
    if curl -fsS --max-time 2 -o /dev/null "$url" 2>/dev/null; then return 0; fi
    sleep 0.5
  done
  return 1
}

port_listeners() { lsof -nP -iTCP:"$PORT" -sTCP:LISTEN 2>/dev/null || true; }
chrome_procs()    { pgrep -f "remote-debugging-port=${CDP}" 2>/dev/null || true; }

cleanup() {
  [ "$CLEANED" = 1 ] && return 0
  CLEANED=1
  if [ "$STARTED" != 1 ]; then
    echo "CLEANUP skipped：本次未启动任何进程"
    CLEANUP_RC=0
    return 0
  fi
  # 1) 精确 PID：杀自己起的两个进程组
  [ -n "$VITE_PID" ]   && kill -TERM -- "-$VITE_PID"   2>/dev/null
  [ -n "$CHROME_PID" ] && kill -TERM -- "-$CHROME_PID" 2>/dev/null
  # 2) 等它们退干净（最多 ~10s）
  local i out pg p
  for i in $(seq 1 40); do
    out="$(port_listeners)"; pg="$(chrome_procs)"
    [ -z "$out" ] && [ -z "$pg" ] && break
    sleep 0.25
  done
  # 3) 兜底 SIGKILL：只打「本脚本断言过是空的」端口 / 调试口上的残留 PID
  #    （前置检查已确认这两个口当时没别人占，所以命中的必是自己起的进程）
  if [ -n "$(port_listeners)" ] || [ -n "$(chrome_procs)" ]; then
    [ -n "$VITE_PID" ]   && kill -KILL -- "-$VITE_PID"   2>/dev/null
    [ -n "$CHROME_PID" ] && kill -KILL -- "-$CHROME_PID" 2>/dev/null
    for p in $(lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t 2>/dev/null); do
      kill -KILL -- "$p" 2>/dev/null
    done
    for p in $(pgrep -f "remote-debugging-port=${CDP}" 2>/dev/null); do
      kill -KILL -- "$p" 2>/dev/null
    done
    sleep 1
  fi
  # 4) 断言：两个都必须返空
  out="$(port_listeners)"; pg="$(chrome_procs)"
  if [ -z "$out" ] && [ -z "$pg" ]; then
    echo "CLEANUP ok：lsof -nP -iTCP:${PORT} -sTCP:LISTEN 为空；pgrep -f remote-debugging-port=${CDP} 为空"
    CLEANUP_RC=0
  else
    echo "CLEANUP FAIL：仍残留 lsof=[${out}] pgrep=[${pg}]" >&2
    CLEANUP_RC=1
  fi
}
CLEANUP_RC=0
trap 'cleanup' EXIT
trap 'cleanup; exit 130' INT TERM

# ---------- 前置：端口别撞 ----------
if [ -n "$(port_listeners)" ]; then
  echo "SKIP 端口 ${PORT} 已被占用，先改 --port" >&2
  exit 1
fi
if [ -n "$(chrome_procs)" ]; then
  echo "SKIP 已有 remote-debugging-port=${CDP} 的 Chrome，先改 --cdp" >&2
  exit 1
fi

# ---------- python 解释器（门依赖 websocket-client；Homebrew python 常没有） ----------
PY_SEL=""
for cand in python3 /usr/bin/python3 /opt/homebrew/bin/python3; do
  if "$cand" -c 'import websocket' >/dev/null 2>&1; then PY_SEL="$cand"; break; fi
done
if [ -z "$PY_SEL" ]; then
  echo "FATAL: 找不到带 websocket 模块的 python3（pip3 install websocket-client）"
  exit 1
fi
echo "python  $PY_SEL"

# ---------- 起 vite ----------
# 演示数据编译期开关（src/flags.ts）：九道门钉的全是内置演示源 / fixture 数据，
# 必须让 vite 拿到 VITE_FIXTURE=1 才会把演示分支编进去（缺省 = 生产零演示，门会全挂）。
export VITE_FIXTURE=1
VITE_PID="$(spawn_bg "$LOG_DIR/vite.log" pnpm exec vite --port "$PORT" --strictPort)"
STARTED=1
echo "vite  pid=$VITE_PID  → $BASE  （日志 $LOG_DIR/vite.log）"
if ! wait_http "$BASE/" 60; then
  echo "FAIL 起 vite 超时（60s）：$BASE/" >&2
  tail -n 30 "$LOG_DIR/vite.log" >&2 || true
  exit 1
fi

# ---------- 起 headless Chrome ----------
CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
if [ ! -x "$CHROME_BIN" ]; then
  CHROME_BIN="$(command -v google-chrome || command -v chromium || command -v chromium-browser || true)"
fi
if [ -z "$CHROME_BIN" ]; then
  echo "FAIL 找不到 Chrome 可执行文件" >&2
  exit 1
fi
CHROME_PID="$(spawn_bg "$LOG_DIR/chrome.log" "$CHROME_BIN" \
  --headless=new \
  --remote-debugging-port="$CDP" \
  --user-data-dir="$CHROME_PROFILE" \
  --no-first-run --no-default-browser-check \
  --autoplay-policy=no-user-gesture-required \
  about:blank)"
echo "chrome pid=$CHROME_PID  → 127.0.0.1:$CDP  （日志 $LOG_DIR/chrome.log）"
if ! wait_http "http://127.0.0.1:${CDP}/json/version" 60; then
  echo "FAIL 起 Chrome 超时（60s）：CDP :$CDP" >&2
  tail -n 30 "$LOG_DIR/chrome.log" >&2 || true
  exit 1
fi

# ---------- 逐门跑 ----------
pass=0; fail=0; skip=0
declare -a ROWS=()
for g in "${GATES[@]}"; do
  out="$(${PY_SEL} "$ROOT/qa/gates/${g}.py" --base "$BASE" --cdp "$CDP" 2>&1)"
  rc=$?
  line="$(printf '%s\n' "$out" | tail -n 1)"
  case "$rc" in
    0) st="PASS"; pass=$((pass + 1)) ;;
    1) st="FAIL"; fail=$((fail + 1)) ;;
    2) st="SKIP"; skip=$((skip + 1)) ;;
    *)
      st="FAIL"; fail=$((fail + 1))
      ;;
  esac
  # 门自己没打规范行（崩溃/被截断）→ 补一行规范输出，保证汇总表每行都是 `状态 gate 读数`
  case "$line" in
    PASS\ *|FAIL\ *|SKIP\ *) ;;
    *) line="${st} ${g} rc=${rc} $(printf '%s' "${line:-无输出}" | tr '\n' ' ')" ;;
  esac
  printf '%s\n' "$line"
  ROWS+=("$line")
done

# ---------- 汇总表 ----------
echo "========== 汇总 =========="
for r in "${ROWS[@]}"; do printf '  %s\n' "$r"; done
echo "--------------------------"
printf 'PASS=%d  FAIL=%d  SKIP=%d  （共 %d 门）\n' "$pass" "$fail" "$skip" "${#GATES[@]}"

# ---------- 清理 + 断言（trap 里也会再跑一次，幂等） ----------
cleanup

if [ "$fail" -gt 0 ] || [ "$CLEANUP_RC" -ne 0 ]; then exit 1; fi
exit 0

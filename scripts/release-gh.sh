#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (C) 2026 流播 LunaBox contributors
#
# 发布一个 macOS 版到 GitHub Releases —— 客户端 `btn_update` 的更新源就是这个 Release。
#
# 用法：
#   GITHUB_TOKEN=ghp_xxx bash scripts/release-gh.sh            # 构建 + 发版
#   GITHUB_TOKEN=ghp_xxx bash scripts/release-gh.sh --skip-build
#   GITHUB_TOKEN=ghp_xxx bash scripts/release-gh.sh --draft
#   GITHUB_TOKEN=ghp_xxx bash scripts/release-gh.sh --with-android   # 同时出 Android APK
#
# 依赖：pnpm / cargo / curl / python3；token 需要 `repo` 权限（私有仓库）或 `public_repo`
# （公开仓库）。token 只从环境变量读，不落盘、不写进仓库。
#
# 产物：LunaBox_<ver>_<arch>.dmg、LunaBox_<ver>_<arch>.app.zip、
#       LunaBox_<ver>_arm64.apk（--with-android 时；已 zipalign + apksigner 签名）、
#       SHA256SUMS.txt（客户端可用来核对，与 PPP 的「有 m 必有 sha256」同一口径）。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

REPO="cloud-cottage/lunabox"
SKIP_BUILD=0
DRAFT=0
WITH_ANDROID=0
for arg in "$@"; do
  case "$arg" in
    --skip-build) SKIP_BUILD=1 ;;
    --draft) DRAFT=1 ;;
    --with-android) WITH_ANDROID=1 ;;
    *) echo "未知参数：$arg" >&2; exit 2 ;;
  esac
done

if [ -z "${GITHUB_TOKEN:-}" ]; then
  echo "缺少 GITHUB_TOKEN（需要 repo / public_repo 权限）" >&2
  exit 2
fi

VER="$(python3 -c 'import json;print(json.load(open("package.json"))["version"])')"
TAG="v${VER}"
echo "== 发布 $REPO $TAG =="

if [ "$SKIP_BUILD" -eq 0 ]; then
  echo "-- 构建（Vite + Tauri）"
  pnpm build >/dev/null
  # shellcheck disable=SC1091
  [ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"
  # ⚠️ tauri.conf 的 bundle.targets 只有 app/msi/nsis（Windows 用的两档在 macOS 不产出），
  # 所以 dmg 必须在这里显式指定，否则 `bundle/macos/` 里只会有 .app，产物只剩 zip。
  pnpm tauri build --bundles app,dmg >/dev/null

  if [ "$WITH_ANDROID" -eq 1 ]; then
    echo "-- 同步移动端图标（gen 里默认是模板占位图标）"
    bash scripts/sync-mobile-icons.sh
    echo "-- 构建 Android APK（aarch64）"
    export JAVA_HOME="${JAVA_HOME:-/opt/homebrew/Cellar/openjdk@17/17.0.21.1/libexec/openjdk.jdk/Contents/Home}"
    export ANDROID_HOME="${ANDROID_HOME:-/opt/homebrew/share/android-commandlinetools}"
    export NDK_HOME="${NDK_HOME:-$ANDROID_HOME/ndk/26.1.10909125}"
    pnpm tauri android build --apk --target aarch64 >/dev/null
  fi
fi

BUNDLE="src-tauri/target/release/bundle/macos"
DMG_DIR="src-tauri/target/release/bundle/dmg"
# 只认**当前版本**的 dmg，且排除 `rw.*`（那是 dmgbuild 的中间镜像，历史遗留会骗过 `ls -t`）
DMG="$(ls -t "$DMG_DIR"/LunaBox_"${VER}"_*.dmg 2>/dev/null | grep -v '/rw\.' | head -1 || true)"
APP="$(ls -td "$BUNDLE"/*.app 2>/dev/null | head -1 || true)"
if [ -z "$DMG" ]; then
  echo "没找到 dmg（${DMG_DIR}/LunaBox_${VER}_*.dmg）—— 先跑 pnpm tauri build --bundles app,dmg" >&2
  exit 1
fi

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
OUT_DMG="$STAGE/$(basename "$DMG")"
cp "$DMG" "$OUT_DMG"
OUT_ZIP=""
if [ -n "$APP" ]; then
  OUT_ZIP="$STAGE/LunaBox_${VER}_$(basename "$DMG" | sed -E 's/^LunaBox_[0-9.]+_//; s/\.dmg$//').app.zip"
  ( cd "$(dirname "$APP")" && ditto -c -k --sequesterRsrc --keepParent "$(basename "$APP")" "$OUT_ZIP" )
fi

# ── Android APK（可选）：zipalign → apksigner 签名 → 命名为 LunaBox_<ver>_arm64.apk ──
# 顺序不能反：先签后 align 会验签失败。keystore 与口令在 ~/.config/lunabox/（600，不入仓）。
OUT_APK=""
if [ "$WITH_ANDROID" -eq 1 ]; then
  RAW_APK="src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk"
  if [ ! -f "$RAW_APK" ]; then
    echo "没找到 APK：$RAW_APK" >&2
    exit 1
  fi
  BT="$(ls -d /opt/homebrew/share/android-commandlinetools/build-tools/* 2>/dev/null | sort -V | tail -1)"
  [ -x "$BT/apksigner" ] || { echo "找不到 apksigner（$BT）" >&2; exit 1; }
  KS="$HOME/.config/lunabox/android-release.jks"
  ENVF="$HOME/.config/lunabox/android-signing.env"
  [ -f "$KS" ] && [ -f "$ENVF" ] || { echo "缺 Android 签名材料（$KS / $ENVF）" >&2; exit 1; }
  # shellcheck disable=SC1090
  ALIAS="$(grep '^ALIAS=' "$ENVF" | cut -d= -f2-)"
  STOREPASS="$(grep '^STOREPASS=' "$ENVF" | cut -d= -f2-)"
  KEYPASS="$(grep '^KEYPASS=' "$ENVF" | cut -d= -f2-)"
  OUT_APK="$STAGE/LunaBox_${VER}_arm64.apk"
  "$BT/zipalign" -f -p 4 "$RAW_APK" "$STAGE/aligned.apk"
  "$BT/apksigner" sign --ks "$KS" --ks-key-alias "$ALIAS" \
    --ks-pass "pass:$STOREPASS" --key-pass "pass:$KEYPASS" \
    --out "$OUT_APK" "$STAGE/aligned.apk" >/dev/null
  "$BT/apksigner" verify "$OUT_APK" >/dev/null
  rm -f "$STAGE/aligned.apk"
fi

SUMS="$STAGE/SHA256SUMS.txt"
( cd "$STAGE" && shasum -a 256 ./*.dmg ./*.zip ./*.apk 2>/dev/null > "$SUMS" || shasum -a 256 ./*.dmg > "$SUMS" )

echo "-- 生成 Release（tag ${TAG}）"
CHANGELOG_HEAD="$(sed -n '1,40p' CHANGELOG.md)"
API="https://api.github.com/repos/${REPO}"
AUTH=(-H "Authorization: Bearer ${GITHUB_TOKEN}" -H "Accept: application/vnd.github+json")

# 已有同 tag 的 Release ⇒ 复用，只补传产物（幂等，可重复跑）
REL_ID="$(curl -sS "${AUTH[@]}" "$API/releases/tags/$TAG" | python3 -c 'import json,sys;print(json.load(sys.stdin).get("id",""))' || true)"
if [ -z "$REL_ID" ]; then
  BODY_FILE="$STAGE/body.json"
  python3 - "$TAG" "$CHANGELOG_HEAD" "$DRAFT" > "$BODY_FILE" <<'PY'
import json, sys
tag, body, draft = sys.argv[1], sys.argv[2], sys.argv[3] == "1"
print(json.dumps({
    "tag_name": tag,
    "name": f"LunaBox 流播 {tag[1:]}",
    "body": body,
    "draft": draft,
    "prerelease": False,
}))
PY
  RESP="$(curl -sS -X POST "${AUTH[@]}" -H 'Content-Type: application/json' --data @"$BODY_FILE" "$API/releases")"
  REL_ID="$(printf '%s' "$RESP" | python3 -c 'import json,sys;d=json.load(sys.stdin);print(d.get("id","") or "")')"
  if [ -z "$REL_ID" ]; then
    echo "创建 Release 失败：$RESP" >&2
    exit 1
  fi
  echo "   Release id=$REL_ID"
else
  echo "   Release 已存在，id=${REL_ID}（只补传产物）"
fi

# 清掉**同版本但名字不在本次清单里**的旧资产（例如早期命名 `LunaBox_1.0.49_universal.dmg`）
KEEP_NAMES="$(basename "$OUT_DMG") $( [ -n "$OUT_ZIP" ] && basename "$OUT_ZIP" ) $( [ -n "$OUT_APK" ] && basename "$OUT_APK" ) SHA256SUMS.txt"
curl -sS "${AUTH[@]}" "$API/releases/$REL_ID/assets" \
  | env PREFIX="LunaBox_${VER}_" KEEP="$KEEP_NAMES" python3 -c 'import json,sys,os
keep = set(os.environ["KEEP"].split())
for a in json.load(sys.stdin):
    if a["name"].startswith(os.environ["PREFIX"]) and a["name"] not in keep:
        print(a["id"], a["name"])' \
  | while read -r aid aname; do
      echo "   ✗ 清理旧资产 $aname"
      curl -sS -X DELETE "${AUTH[@]}" "$API/releases/assets/$aid" >/dev/null
    done || true

echo "-- 上传产物"
for f in "$OUT_DMG" ${OUT_ZIP:+"$OUT_ZIP"} ${OUT_APK:+"$OUT_APK"} "$SUMS"; do
  name="$(basename "$f")"
  # 同名资产已存在 ⇒ 先删后传（GitHub 不接受同名覆盖）
  OLD_ASSET="$(curl -sS "${AUTH[@]}" "$API/releases/$REL_ID/assets" \
    | python3 -c 'import json,sys;n=sys.argv[1];print(next((a["id"] for a in json.load(sys.stdin) if a["name"]==n),""))' "$name" || true)"
  if [ -n "$OLD_ASSET" ]; then
    curl -sS -X DELETE "${AUTH[@]}" "$API/releases/assets/$OLD_ASSET" >/dev/null
  fi
  echo "   ↑ $name ($(du -h "$f" | cut -f1))"
  curl -sS -X POST "${AUTH[@]}" \
    -H "Content-Type: application/octet-stream" \
    --data-binary @"$f" \
    "https://uploads.github.com/repos/${REPO}/releases/${REL_ID}/assets?name=${name}" >/dev/null
done

echo "== 完成：https://github.com/${REPO}/releases/tag/${TAG} =="
echo "客户端 btn_update 读 $API/releases/latest —— 该 Release 若不是 latest（draft 或版本更低），需要先设为最新发布。"

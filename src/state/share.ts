// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 条目分享链接（ppp **v1.0** 口径）。
 *
 * v1.0 起成人标记**不再**是 `x/` 前缀（那是 v0.8 的专用命名空间，已废除），
 * 而是**评级字母**：NC-17 条目字母 `u`/`v`（导入字母 `w`/`x`）。所以：
 *   - 成人源分享 ⇒ `ppp://u|v/<peerId>/<itemId>[#ep]`（字母按 `sha256(identity)%2` 确定性挑选）
 *   - 非成人源分享 ⇒ `ppp://a|b/<peerId>/<itemId>[#ep]`
 * 字母**不参与地址身份**（`addressIdentity` 剥字母），同一 identity 换字母仍是同一条内容，
 * 因此 `adult` 只决定「挑哪一档字母」，不影响能否打开。
 */
import { entryUri, isAdultUri, parseEntryUri } from "../ppp-addr";

/** 该地址是否已带成人评级字母 */
export function hasAdultPrefix(urn: string): boolean {
  return isAdultUri(urn);
}

/**
 * 生成分享链接：成人 ⇒ NC-17 字母；其它 ⇒ 未分级字母。
 * 已经带字母的地址沿用原字母（不重挑），避免「同一条内容两串不同地址」的错觉。
 */
export function shareItemUri(urn: string, adult: boolean): string {
  if (typeof urn !== "string" || !urn.startsWith("ppp://")) return urn;
  const parsed = parseEntryUri(urn);
  if (!parsed) return urn; // 非法 / 非条目形态：原样返回，不做猜测性改写
  if (parsed.adult || (!adult && parsed.letter)) return urn;
  return entryUri(parsed.peerId, parsed.itemId, {
    episodeId: parsed.episodeId,
    adult,
  });
}

/** 反向：把成人字母换成未分级字母（同一 identity 仍指向同一条目） */
export function stripAdultPrefix(urn: string): string {
  const parsed = parseEntryUri(urn);
  if (!parsed || !parsed.adult) return urn;
  return entryUri(parsed.peerId, parsed.itemId, {
    episodeId: parsed.episodeId,
    adult: false,
  });
}

/** 分享链接是否成人（给 UI 决定要不要加「成人内容」提示） */
export function isAdultShareLink(urn: string): boolean {
  return isAdultUri(urn);
}

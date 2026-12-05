/**
 * 条目分享链接的**唯一生成口径**（ppp v0.8.1）。
 *
 * 规则（Kevin 2026-12-05）：成人源（隐藏模式下的 `mature` / `gray` 源）分享出去的
 * 条目链接**必须带最外层 `x/` 前缀** —— 这样对方播放器不拉文档也能识别成人内容，
 * 并按自己的门禁处理；非成人源保持原样（不带 `x`，不代表非成人，仍看文档标记）。
 *
 * 形状：
 *   条目  `ppp://<peerId>/<itemId>[#<episodeId>][?<params>]`
 *   成人  `ppp://x/<peerId>/<itemId>[#<episodeId>][?<params>]`
 *
 * 幂等：已经带 `x/` 的地址原样返回（避免出现 `ppp://x/x/…` 这种非法嵌套）。
 */

export const PPP_PREFIX = "ppp://";

/** 是否已是成人（`x/` 前缀）地址 */
export function hasAdultPrefix(urn: string): boolean {
  if (typeof urn !== "string" || !urn.startsWith(PPP_PREFIX)) return false;
  return urn.slice(PPP_PREFIX.length).toLowerCase().startsWith("x/");
}

/**
 * 生成分享链接：`adult` 为真时加最外层 `x/`；非 ppp 地址（fixture 的 `search:` 等）原样返回。
 */
export function shareItemUri(urn: string, adult: boolean): string {
  if (typeof urn !== "string" || !urn.startsWith(PPP_PREFIX)) return urn;
  if (hasAdultPrefix(urn)) return urn;
  if (!adult) return urn;
  return `${PPP_PREFIX}x/${urn.slice(PPP_PREFIX.length)}`;
}

/** 反向：剥掉 `x/`（分享出去的链接被粘贴回来时用来对照源） */
export function stripAdultPrefix(urn: string): string {
  if (!hasAdultPrefix(urn)) return urn;
  return `${PPP_PREFIX}${urn.slice(PPP_PREFIX.length + 2)}`;
}

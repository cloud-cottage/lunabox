// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { useEffect, useState } from "react";
import { resolveCover, type PppImage } from "../data";

/**
 * M2d：把条目的封面解析成可以直接给 `<img src>` 的地址。
 *
 *  - runtime 档走门面 `resolveCover` —— 带 AES-CBC `transform` 的封面在这里解密，
 *    拿到的是 `blob:` / `data:` 地址；没 transform 的原样返回；
 *  - fixture 档原样返回（夹具不带 transform，行为与改动前逐字一致）；
 *  - **任何失败都降级为现有占位块**：解析 reject → `src` 留空；地址本身坏了
 *    （`onError`）→ 同样退回占位块 —— 不白块、不抛错、不打断渲染。
 */
export type CoverHandle = {
  /** 给 `<img src>` 的地址；空串 = 用占位块 */
  src: string;
  /** `<img onError>`：地址本身也坏掉时退回占位块 */
  onError: () => void;
};

/** 没有 transform 的封面可以立刻用（省一帧占位闪烁）；带 transform 的必须等解密 */
function immediateUrl(image: PppImage | string | undefined): string {
  if (typeof image === "string") return image;
  if (image && !image.transform) return image.url;
  return "";
}

export function useCoverUrl(
  peerId: string | undefined,
  image: PppImage | string | undefined,
): CoverHandle {
  const [src, setSrc] = useState(() => immediateUrl(image));
  const [broken, setBroken] = useState(false);

  /** 用值而不是对象身份做依赖：条目对象每次渲染都是新的 */
  const url = typeof image === "string" ? image : image?.url ?? "";
  const transformKey =
    image && typeof image !== "string" && image.transform
      ? `|${image.transform.key}|${image.transform.iv}`
      : "";
  const dep = `${peerId ?? ""}|${url}|${transformKey}`;

  useEffect(() => {
    if (!peerId || !url) {
      setSrc("");
      return;
    }
    let alive = true;
    setBroken(false);
    resolveCover(peerId, image)
      .then((next) => {
        if (alive) setSrc(next ?? "");
      })
      .catch(() => {
        // 解密 / 下载失败 → 降级占位块（不报错、不白块）
        if (alive) setSrc("");
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dep]);

  return { src: broken ? "" : src, onError: () => setBroken(true) };
}

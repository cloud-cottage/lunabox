// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { beforeEach, describe, expect, it } from "vitest";
import {
  backToPlayerTarget,
  getLastPlay,
  resetLastPlay,
  setLastPlay,
} from "./lastPlay";

/**
 * 主页面 Esc「回到播放窗口」的落点规则（Kevin 2026-12-09）。
 * 判据：有记录且源可见 → 回到那条；否则落到播放窗口默认条目 `/?urn=`。
 */

const always = () => true;
const never = () => false;

describe("lastPlay 记录", () => {
  beforeEach(() => resetLastPlay());

  it("记下非空目标；空 urn 不覆盖上一次", () => {
    expect(getLastPlay()).toBeNull();
    setLastPlay({ urn: "ppp://a/p/i", peerId: "p" });
    expect(getLastPlay()).toEqual({ urn: "ppp://a/p/i", peerId: "p" });
    setLastPlay({ urn: "", peerId: "q" });
    expect(getLastPlay()).toEqual({ urn: "ppp://a/p/i", peerId: "p" });
    setLastPlay(null);
    expect(getLastPlay()).toEqual({ urn: "ppp://a/p/i", peerId: "p" });
  });
});

describe("backToPlayerTarget", () => {
  it("有记录且源可见 → /?urn= 回那条（并做 URL 编码）", () => {
    expect(backToPlayerTarget({ urn: "ppp://b/p/i#e1", peerId: "p" }, always)).toBe(
      `/?urn=${encodeURIComponent("ppp://b/p/i#e1")}`,
    );
    expect(backToPlayerTarget({ urn: "search:p/1#1-1", peerId: "p" }, always)).toBe(
      `/?urn=${encodeURIComponent("search:p/1#1-1")}`,
    );
  });

  it("无记录 → 播放窗口默认条目", () => {
    expect(backToPlayerTarget(null, always)).toBe("/?urn=");
  });

  it("源已不可见（退出隐藏态后的成人源）→ 不回那条", () => {
    expect(backToPlayerTarget({ urn: "ppp://u/p/i", peerId: "p" }, never)).toBe("/?urn=");
  });

  it("peerId 为空 → 无从校验，按不可见处理", () => {
    expect(backToPlayerTarget({ urn: "ppp://a/p/i", peerId: "" }, always)).toBe("/?urn=");
  });
});

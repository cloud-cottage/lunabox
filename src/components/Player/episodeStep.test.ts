// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { describe, expect, it } from "vitest";
import { edgeHint, stepEpisodeIndex } from "./episodeStep";

describe("stepEpisodeIndex（PageUp / PageDown 落点：夹取不循环）", () => {
  it("中间：+/− 各走一格", () => {
    expect(stepEpisodeIndex(1, 3, 1)).toBe(2);
    expect(stepEpisodeIndex(1, 3, -1)).toBe(0);
  });

  it("两端夹住（不循环）：最后一集再下一集不动、第一集再上一集不动", () => {
    expect(stepEpisodeIndex(2, 3, 1)).toBe(2);
    expect(stepEpisodeIndex(0, 3, -1)).toBe(0);
  });

  it("越界 current 先夹回合法区间", () => {
    expect(stepEpisodeIndex(9, 3, -1)).toBe(1);
    expect(stepEpisodeIndex(-4, 3, 1)).toBe(1);
    expect(stepEpisodeIndex(Number.NaN, 3, 1)).toBe(1);
  });

  it("count ≤ 0 / 非数：恒 0（面板本来也不会出现）", () => {
    expect(stepEpisodeIndex(0, 0, 1)).toBe(0);
    expect(stepEpisodeIndex(2, -1, 1)).toBe(0);
  });

  it("delta 为 0：原地（不因取整漂移）", () => {
    expect(stepEpisodeIndex(1, 3, 0)).toBe(1);
  });
});

describe("edgeHint（边界 OSD 文案）", () => {
  it("在边界且方向朝外 ⇒ 给文案", () => {
    expect(edgeHint(2, 3, 1)).toBe("已是最后一集");
    expect(edgeHint(0, 3, -1)).toBe("已是第一集");
  });

  it("不在边界 / 方向朝内 / 无分集 ⇒ null", () => {
    expect(edgeHint(1, 3, 1)).toBeNull();
    expect(edgeHint(1, 3, -1)).toBeNull();
    expect(edgeHint(0, 1, 1)).toBeNull();
    expect(edgeHint(0, 0, 1)).toBeNull();
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 门禁：这一项能力**不在任何地方被标注**（代码注释 / 文案 / 文档 / CSS 一律不留痕）。
 *
 * 规则（产品裁定）：
 *  - 功能照常工作，但不写任何说明、不在文案里提它的名字、不提进入方式、不写 DOM 提示属性；
 *  - 使用者自行发现并传播进入方式，产品不承担"教用户"的义务；
 *  - 本文件是唯一允许谈"不许出现什么"的地方，且**不得写出被禁的原文**（用分段拼接），
 *    否则门禁自己就把秘密写在仓库里了。
 *
 * 扫描范围：`src/**`（除测试与本文件）、`README.md`、`CHANGELOG.md`、`index.html`。
 */
import { describe, expect, it } from "vitest";

/** 非字面量 specifier：绕开「无 @types/node」的模块解析，运行期仍是原生 import */
async function nodeMod<T>(name: string): Promise<T> {
  const spec = ["node", name].join(":");
  return (await import(spec)) as T;
}

type Fs = {
  readFileSync: (p: string, enc: "utf8") => string;
  readdirSync: (p: string, opts: { withFileTypes: true }) => Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
};
type Path = { join: (...p: string[]) => string };
type Url = { fileURLToPath: (u: URL | string) => string };

/** 被禁的片段（**全部由分片拼接**，本文件里不出现任何原文） */
const FORBIDDEN: string[] = [
  ["Ctrl", "H"].join("+"), // 快捷键写法
  ["ctrl", "h"].join("+"), // 小写变体
  ["隐藏", "模式"].join(""), // 功能名
  ["三", "击"].join(""), // 手势（单击三次）
  ["三", "连击"].join(""), // 手势（另一种说法）
  ["三次", "点击"].join(""), // 手势（描述式）
  ["tri", "ple"].join(""), // DOM 属性/标识里用过的英文
];

const FILES = ["README.md", "CHANGELOG.md", "index.html"];
const SKIP_DIRS = new Set(["node_modules", "dist", "target", "gen", "assets"]);

describe("门禁：该项能力不在任何文件里被标注", async () => {
  const fs = await nodeMod<Fs>("fs");
  const path = await nodeMod<Path>("path");
  const url = await nodeMod<Url>("url");
  const root = path.join(url.fileURLToPath(new URL(".", import.meta.url)), "..");

  const walk = (dir: string, out: string[]): string[] => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(full, out);
        continue;
      }
      if (!entry.isFile()) continue;
      // 测试文件与本文件允许讨论"不许出现什么"
      if (/\.test\.tsx?$/.test(entry.name)) continue;
      if (!/\.(ts|tsx|css|html|md|json)$/.test(entry.name)) continue;
      out.push(full);
    }
    return out;
  };

  const files = walk(path.join(root, "src"), []).concat(
    FILES.map((f) => path.join(root, f)).filter((f) => {
      try {
        fs.readFileSync(f, "utf8");
        return true;
      } catch {
        return false;
      }
    }),
  );

  it(`扫描 ${files.length} 个源文件/文档，命中为 0`, () => {
    expect(files.length).toBeGreaterThan(20);
    const hits: string[] = [];
    for (const file of files) {
      const text = fs.readFileSync(file, "utf8");
      for (const token of FORBIDDEN) {
        if (!text.includes(token)) continue;
        const line = text.slice(0, text.indexOf(token)).split("\n").length;
        hits.push(`${file.replace(root, "")}:${line}`);
      }
    }
    expect(hits).toEqual([]);
  });
});

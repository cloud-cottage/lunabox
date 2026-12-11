// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 门禁：这一项能力**不在任何地方被标注**（代码注释 / 文案 / 文档 / CSS 一律不留痕）。
 *
 * 三处例外（产品裁定）：导入确认弹窗 / 重复导入提示 / 侧栏退出按钮 —— 这三处**必须**说出
 * 「隐藏模式」，否则用户导入后找不到内容、也不知道自己在退出什么。快捷键与手势在任何地方都不提。
 *
 * 规则（产品裁定）：
 *  - 功能照常工作，但不写任何说明、不在文案里提它的名字、不提进入方式、不写 DOM 提示属性；
 *  - 使用者自行发现并传播进入方式，产品不承担"教用户"的义务；
 *  - 本文件是唯一允许谈"不许出现什么"的地方，且**不得写出被禁的原文**（用分段拼接），
 *    否则门禁自己就把秘密写在仓库里了。
 *
 * 扫描范围：`src/**`、`qa/**`、`src-tauri/src/**`、`README.md`、`CHANGELOG.md`、`index.html`。
 * 加速串在 Rust 侧是分段拼接的，因此本门禁没有豁免项。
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

/** 功能名（唯一允许在三处出现的词） */
const MODE_NAME = ["隐藏", "模式"].join("");

/** 允许出现 MODE_NAME 的三句原文（导入确认弹窗 / 重复导入提示 / 侧栏退出按钮） */
const MODE_NAME_ALLOWED_SNIPPETS = [
  ["仅在", MODE_NAME, "下可见"].join(""),
  ["退出", MODE_NAME].join(""),
  /**
   * 第 4 处例外（Kevin 2026-12-09 裁定）：模式切换的中央 toast 要点名当前状态，
   * 否则切进第三态后没有任何反馈。只放行「toast 标签行」这一种写法。
   */
  ["label: \"", MODE_NAME, "\""].join(""),
];

const FILES = ["README.md", "CHANGELOG.md", "index.html", "src-tauri/Cargo.toml"];
const SCAN_DIRS = ["src", "qa", "src-tauri/src"];
const SKIP_DIRS = new Set(["node_modules", "dist", "target", "gen", "assets", ".qa"]);
const EXT = /\.(ts|tsx|css|html|md|json|rs|toml|py)$/;

describe("门禁：该项能力不在任何文件里被标注", async () => {
  const fs = await nodeMod<Fs>("fs");
  const path = await nodeMod<Path>("path");
  const url = await nodeMod<Url>("url");
  const root = path.join(url.fileURLToPath(new URL(".", import.meta.url)), "..");

  const walk = (dir: string, out: string[]): string[] => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        // 跳过隐藏目录（QA 的 .chrome-* 浏览器档案里有海量第三方数据）
        if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith(".")) walk(full, out);
        continue;
      }
      if (!entry.isFile()) continue;
      // 测试文件与本文件允许讨论"不许出现什么"
      if (/\.test\.tsx?$/.test(entry.name)) continue;
      if (!EXT.test(entry.name)) continue;
      out.push(full);
    }
    return out;
  };

  const files = SCAN_DIRS.flatMap((d) => walk(path.join(root, d), [])).concat(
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
      const lines = text.split("\n");
      for (let i = 0; i < lines.length; i += 1) {
        for (const token of FORBIDDEN) {
          if (!lines[i].includes(token)) continue;
          if (token === MODE_NAME && MODE_NAME_ALLOWED_SNIPPETS.some((t) => lines[i].includes(t))) break;
          hits.push(`${file.replace(root, "")}:${i + 1}`);
          break;
        }
      }
    }
    expect(hits).toEqual([]);
  });
});

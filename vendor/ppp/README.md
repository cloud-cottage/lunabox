<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Copyright (C) 2026 流播 LunaBox contributors -->

# vendor/ppp — 内置的 PPP SDK（@ppp/core · @ppp/runtime · @ppp/hpp-bridge）

这三个包是 [PPP 协议 SDK](https://github.com/co-drink/ppp) 的源码 + 构建产物副本，
**随仓入库**（vendored）以便本仓自包含构建。

| 项 | 值 |
|---|---|
| 上游仓库 | `co-drink/ppp` |
| 同步自 commit | `b038d1f20650d265b89fb500d90a9594b496a065` |
| 同步时间 | 2026-12-06T05:03:12Z |
| 许可证 | AGPL-3.0-only（与上游、与本仓一致，2026-12-06 由 Kevin 裁定） |

## 为什么要随仓

本仓曾以 `file:../ppp/packages/*` 引用**同级目录**的 ppp 检出，导致：

- 任何人 clone 本仓后 `pnpm install` 必失败（没有 `../ppp`）；
- GitHub Actions 的 macOS runner 也读不到它（私有仓 + 无凭据）。

现在依赖改成 `file:vendor/ppp/*`，**clone → install → build 一条命令走完**，CI 不再需要任何私有凭据。

## 怎么同步上游

```bash
# 上游更新后（本地有 ../ppp 检出即可）
scripts/sync-ppp.sh
pnpm install && pnpm run test
```

脚本会：① 拷贝 `packages/{core,runtime,hpp-bridge}` 的 `src/` + `dist/` + `package.json`；
② 把包内 `workspace:*` 依赖改写成 `file:../<name>`；③ 更新本文件里的 commit 与时间。

## 不要手改这里的代码

改动会随下次同步被覆盖；要改请改上游 `co-drink/ppp`，再同步过来。

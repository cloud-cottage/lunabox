# 流播 · LunaBox

> 中文名 **流播**　英文名 **LunaBox**　仓库目录 **lunabox**

一款**空壳聚合播放器**：不内置任何内容源，不存储、不分发任何音视频内容。
所有内容由你自行导入的 PPP 源在运行时接入，产品本身只是一个客户端壳。

## 一、是什么

- 聚合播放器 + 双档接入引擎：把异构媒体源统一进同一套「浏览 → 搜索 → 详情 → 播放」体验。
- **不内置源、不提供官方源列表**；无账号、无支付、无运营后台，不建设任何服务端。
- 内容由用户自己导入的源在运行时提供，本产品不生产、不存储、不分发内容。
- Tauri 2 单栈三端：**macOS（已发布）**、**Android（已出 arm64 APK）**、**iOS（CI 出未签名 IPA，签名分发待 Apple 账号）**。

## 二、两档数据源

两档共用同一套 **PPP View**（`sections / items / detail+playlists / streams`），
播放器 UI 只关心播放，不感知档位：

| 档位 | 标识 | 载体 | 说明 |
|---|---|---|---|
| L0 | `ppp-static` | 单个静态 JSON | 零代码发布播放地址；条目自带 detail 层级；本地子串搜索（UI 标注「本地搜索」） |
| L1 | `hpp` | 单文件 JS 插件（HPP 1.0） | 全部 8 个能力命名空间；在能力收窄的独立 realm 中运行 |

**开关在设置页**：`flow.settings.dataSource`，取值 `fixture | runtime`，**默认 `fixture`**（内置夹具）。
切到 `runtime` 后由 `@ppp/runtime` 加载上述两档源，**刷新页面生效**。

## 三、架构三层

- **界面层（React + TypeScript）**：首页舞台 / 分类 / 搜索 / 片库 / 源管理 / 详情抽屉 / 播放器 / 设置。
  **不出网**——不直接访问上游站点。
- **数据门面 `src/data`**：UI 与数据源之间**唯一的切换点**；页面一律从 `.../data` 取数据，
  fixture 与 runtime 两套实现按开关分支，接新数据源只改这里。
- **原生层 `src-tauri`（Rust）**：本地 HTTP 媒体代理——只监听 `127.0.0.1:0`（随机端口）＋ token 闸；
  m3u8 全 URI 改写为经代理地址；透传 Range / 206；SSRF 拦截（仅 http/https，拒绝字面内网与回环地址）。
  防盗链所需的 UA / Referer 由原生层统一注入，脚本不可篡改。

## 四、怎么跑

前置：**没有外部依赖** —— `@ppp/core` / `@ppp/runtime` / `@ppp/hpp-bridge` 已随仓入库
（`vendor/ppp/`，AGPL-3.0-only），clone 完直接 `pnpm install` 即可。

上游 ppp 更新后同步：`scripts/sync-ppp.sh`（改的是 `vendor/ppp/`，勿手改其中代码）。

```bash
pnpm install
pnpm dev          # 浏览器开发服 http://127.0.0.1:5296（strictPort）
pnpm tauri dev    # 桌面壳（macOS）
pnpm test         # 单元测试（vitest run）
pnpm tauri build  # 打包，产物 target/release/bundle/macos/LunaBox.app
```

其他脚本：`pnpm build`（`tsc && vite build`）、`pnpm preview`（5296 预览）。

### 三端构建

| 端 | 命令 | 产物 |
|---|---|---|
| macOS | `pnpm tauri build --target universal-apple-darwin --bundles app` | `LunaBox.app`（universal）→ 自行 `hdiutil` 打 dmg |
| Android | `pnpm tauri android build --apk --target aarch64` | `src-tauri/gen/android/app/build/outputs/apk/**/app-*-unsigned.apk` → `zipalign` + `apksigner` |
| iOS | 见 `.github/workflows/ios.yml`（GitHub macOS runner） | `LunaBox-unsigned.ipa`（artifact） |

Android 需要 JDK 17 + Android SDK/NDK（`ANDROID_HOME`、`NDK_HOME`）；iOS 需要 Xcode，
**本机没有就走 CI**（runner 自带 Xcode）。

## 五、怎么验

```bash
bash qa/run-all.sh --port 5304 --cdp 9344
```

自起 vite + headless Chrome，逐门跑 9 道**只读**验收门，出汇总表并按 PID 清理断言；
退出码 `0` = 九门全 PASS（SKIP 不算失败），`1` = 有 FAIL / 起不来 / 清理不干净。

| 门 | 验什么 |
|---|---|
| G1 | 六条路由与页面标记一一对应；⌘K 聚焦搜索框 |
| G2 | 播放器快捷键：Space / ←→ / M / F |
| G3 | 控制栏闲置 3s 淡出，鼠标回显 ≤500ms |
| G4 | 详情抽屉挤压视频区（差值 ≥358px），移动端为底部抽屉 |
| G5 | 搜索三档范围、本地历史 ≤20 条去重置顶、综合合并卡 |
| G6 | 切源无残留 + 分页游标到「已经到底了」 |
| G7 | 收藏 / 片库 / 源停用联动 |
| G8 | 375 宽下六路由均无横向溢出 |
| G9 | 静态红线：组件内无 hex 字面量（`theme.css` 除外）、无 `hghub|minireel` 字样 |

**已知环境限制（属环境，不是代码缺陷）**：

1. headless Chrome **拒绝全屏请求** ⇒ **G2 的 F（全屏）子项恒 FAIL**，该门其余子项仍须通过。
2. `--headless=new` 下 rAF 被节流到约 10fps ⇒ G3 回显阈值定为 ≤500ms，不要改回 100ms。
3. `document.fullscreenElement` 在 headless 不可靠 ⇒ G2 的 F 只断言 `fs-btn` 的 `aria-pressed`。
4. 演示态首页没有媒体 ⇒ G2 自挂 `qa/media/gate-test.mp4`（30s）；拿不到媒体记 SKIP。
5. 绝对内文长度与绝对像素不作判据，只断言差值与行为。

## 六、合规红线

- **不内置任何具体站点的内容源**，不提供官方源列表；源的导入、启停、删除全部由用户本人完成。
- **不做**批量下载、批量抓取、去水印、二次分发等对上游造成压力或侵犯权利的行为。
- **不接入**需破解会员或绕过加密的 DRM / 强版权内容。
- 参考 Minireel / HGhub **只借信息架构与交互范式**（导航划分、页面职责、「统一播放器 + 详情抽屉」形态、
  搜索三档范围模型等）；**其代码、样式 token、图标、文案、截图、品牌一律未使用**，实现全部原创。
  口径：**同气质、不同实现**。
- L1 脚本在能力收窄的独立 realm 中运行（只注入 `hg`、禁 `import`），
  这**不是 VM 级沙箱**，文档与 UI 均不作此宣称。

## 七、已知限制（0.2.0）

- **播放依赖源自身的可达性**：客户端只做「解析 → 代理 → 交给 hls.js」。若源提供的地址在你的网络到不了（典型：中国移动 IPv6 IPTV 专网 `[2409:…]`，电信/联通网络直连会被拒），界面会报 `HTTP 502 · 上游不可达（连接被拒/超时；该地址可能仅限特定运营商网络，或已失效）`——这是源的限制，不是播放器的。可达的 https HLS 源已实测可播、可拖动、可变速。
- **不内置任何内容源**：出厂为空，首页/分类/片库/搜索均为空状态，需要自己导入源清单（`ppp://i/…` 一键导入，或在源管理页粘贴地址 / JSON / 本地文件）。
- **验收环境相关**：无头浏览器里**后台标签页不会触发 `MediaSource.sourceopen`**（`readyState` 恒 0）。任何播放验收都必须先把目标标签置前台（CDP `Page.bringToFront`），否则会把环境限制误判成产品缺陷。
- **快捷键当前固定不可修改**：`Ctrl+Q`（老板键）、`Ctrl+N`（无痕）固定注册；用户自定义快捷键列入后续版本。

## 八、许可证

本仓库以 **GNU Affero 通用公共许可证 v3.0（AGPL-3.0-only）** 发布，完整条款见 [`LICENSE`](LICENSE)。

```
Copyright (C) 2026 流播 LunaBox contributors

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as published
by the Free Software Foundation, version 3 of the License.
```

- **OSI 认可的开源许可**：可自由使用、修改、再分发，包括商业使用。
- 分发（含以网络服务方式提供）衍生作品时，必须以 AGPL-3.0 公开对应源代码，并保留版权与免责声明。
- 仓库内引用的第三方依赖（Tauri 2、hls.js、React、axum/hyper、ppp 等）仍按各自原始许可证分发，
  不受本许可证约束，也不因本许可证而被再许可。
- 本许可**不含**商标授权；非官方渠道的打包产物不受支持。

## 九、免责声明

本产品**仅为客户端壳**：不内置、不分发、不推荐任何内容源，导入与启用均由用户本人完成。
用户通过本产品接入的源及其内容，**责任归属接入方**；因上游内容、脚本或第三方站点引发的
合规与法律问题，与本产品及贡献者无关。作品按「原样」提供，不附带任何形式明示或默示担保。

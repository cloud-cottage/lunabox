# 流播 · LunaBox

> 中文名 **流播**　英文名 **LunaBox**　仓库目录 **lunabox**

一款**空壳聚合播放器**：不内置任何内容源，不存储、不分发任何音视频内容。
所有内容由你自行导入的 PPP 源在运行时接入，产品本身只是一个客户端壳。

- 不内置源、不提供官方源列表；无账号、无支付、无运营后台，不建设任何服务端。
- 内容由用户自己导入的源在运行时提供，本产品不生产、不存储、不分发内容。

## 一、两档数据源

两档共用同一套 **PPP View**（`sections / items / detail+playlists / streams`），
播放器 UI 只关心播放，不感知档位：

| 档位 | 标识 | 载体 | 说明 |
|---|---|---|---|
| L0 | `ppp-static` | 单个静态 JSON | 零代码发布播放地址；条目自带 detail 层级；本地子串搜索（UI 标注「本地搜索」） |
| L1 | `hpp` / `ppp` | 单文件 JS 插件 | 全部 8 个能力命名空间；在能力收窄的独立 realm 中运行。`hpp` 与 `ppp` 走**同一条加载路径**，区别只在评级来源（见下） |

开关在设置页：`flow.settings.dataSource`，取值 `fixture | runtime`，**默认 `fixture`**（内置夹具）；
切到 `runtime` 后由 `@ppp0/runtime` 加载上述两档源，刷新页面生效。

## 二、架构三层

- **界面层（React + TypeScript）**：四角图标导航（启动页＝分类页）/ 搜索 / 片库 / 源管理 / 详情抽屉 / 播放页（`/?urn=`）/ 设置。
  **不出网**——不直接访问上游站点。
- **数据门面 `src/data`**：UI 与数据源之间**唯一的切换点**；页面一律从 `.../data` 取数据，
  fixture 与 runtime 两套实现按开关分支，接新数据源只改这里。
- **原生层 `src-tauri`（Rust）**：本地 HTTP 媒体代理——只监听 `127.0.0.1:0`（随机端口）＋ token 闸；
  m3u8 全 URI 改写为经代理地址；透传 Range / 206；SSRF 拦截（仅 http/https，拒绝字面内网与回环地址）。
  防盗链所需的 UA / Referer 由原生层统一注入，脚本不可篡改。

## 三、依赖与运行

依赖是 npm 上公开发布的 **`@ppp0/{core,runtime,hpp-bridge}@^0.2.1`**（AGPL-3.0-only，ESM + CJS 双构建，
Node ≥18）。**不需要**同级 checkout 任何 SDK 仓 —— 公开仓 clone 即可构建。

```bash
pnpm install
pnpm dev          # 浏览器开发服 http://127.0.0.1:5296（strictPort）
pnpm tauri dev    # 桌面壳（macOS）
pnpm test         # 单元测试（vitest run）
pnpm build        # tsc && vite build
pnpm tauri build  # 打包，产物 target/release/bundle/macos/LunaBox.app
```

`.npmrc` 里只给 `@ppp0` 指定官方 registry（该 scope 是刚发布的包，国内镜像通常滞后）。

## 四、验收

```bash
bash qa/run-all.sh --port 5304 --cdp 9344
```

自起 vite + headless Chrome，逐门跑 9 道**只读**验收门、出汇总表、按 PID 清理断言；
退出码 `0` = 全 PASS（SKIP 不算失败）。每道门验什么、已知环境限制与阈值来历，
统一看 **[`qa/README.md`](qa/README.md)**（单一来源，本文件不复述）。

## 五、发布与平台状态

`v1.0.0` 三端产物见 [Releases](https://github.com/cloud-cottage/lunabox/releases/tag/v1.0.0)，
校验和随附 `SHA256SUMS.txt`。

| 平台 | 产物 | 状态 |
|---|---|---|
| macOS 11+ | `LunaBox_1.0.0_universal.dmg` / `.app.zip`（universal） | 可用；**未公证**（无开发者证书） |
| Android 7.0+ | `LunaBox_1.0.0_arm64.apk`（arm64-v8a，自签名） | 可用，侧载安装 |
| iOS 15.0+ | `LunaBox_1.0.0_ios_unsigned.ipa`（arm64） | **未签名**，需自签后侧载 |

iOS 由 GitHub Actions 出包（`.github/workflows/ios.yml`，推 `v*` tag 或手动触发，不需要任何 secret）。
签名 / 公证 / TestFlight 均待 Apple 开发者账号。

## 六、评级与门禁

- 地址自带单一评级字段 `rate`（字母 `a`–`x`）；`u/v/w/x` 即成人内容，协议层**只透传不拦人**。
- 评级字母**不参与地址身份**：`ppp://a/…` ≡ `ppp://u/…`，缓存 / 去重 / 收藏 / 进度一律按身份键。
- 协议族三档评级：`hpp` 恒 NC-17、`ppp` 看 `meta.mature`、L0 看 `peer.mature`；客户端只收紧不放宽。
- 门禁归宿主：成人内容需在导入时确认，之后仅在隐藏模式下可见。

## 七、合规红线

- **不内置任何具体站点的内容源**，不提供官方源列表；源的导入、启停、删除全部由用户本人完成。
- **不做**批量下载、批量抓取、去水印、二次分发等对上游造成压力或侵犯权利的行为。
- **不接入**需破解会员或绕过加密的 DRM / 强版权内容。
- 参考 Minireel / HGhub **只借信息架构与交互范式**；**其代码、样式 token、图标、文案、截图、品牌一律未使用**，
  实现全部原创 —— 口径：**同气质、不同实现**。
- L1 脚本在能力收窄的独立 realm 中运行（只注入 `hg`、禁 `import`），这**不是 VM 级沙箱**，文档与 UI 均不作此宣称。

## 八、已知限制

- **播放依赖源自身的可达性**：客户端只做「解析 → 代理 → 交给 hls.js」。源地址在你网络到不了时
  （典型：仅限特定运营商专网的地址）界面报 `HTTP 502 · 上游不可达`——这是源的限制，不是播放器的。
- **不内置任何内容源**：出厂为空，四页均为空状态，需自行导入源清单。
- **无头浏览器不触发 `MediaSource.sourceopen`**：任何播放验收都要先把标签页置前台
  （CDP `Page.bringToFront`），否则会把环境限制误判成产品缺陷。
- **快捷键固定不可修改**：`Ctrl+Q`（老板键）、`Ctrl+N`（无痕）固定注册，自定义列入后续版本。
- macOS 未公证：首次打开需右键 → 打开，或 `xattr -dr com.apple.quarantine /Applications/LunaBox.app`。

## 九、许可证与免责

以 **GNU Affero 通用公共许可证 v3.0（AGPL-3.0-only）** 发布，完整条款见 [`LICENSE`](LICENSE)。
可自由使用、修改、再分发（含商业使用）；以网络服务方式提供衍生作品时须公开对应源代码并保留版权声明。
第三方依赖（Tauri 2、hls.js、React、`@ppp0/*` 等）按各自原始许可证分发，不受本许可约束。

本产品**仅为客户端壳**：不内置、不分发、不推荐任何内容源。用户接入的源及其内容，**责任归属接入方**；
因上游内容、脚本或第三方站点引发的合规与法律问题，与本产品及贡献者无关。作品按「原样」提供，不附带任何担保。

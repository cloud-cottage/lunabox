# 更新日志

本文件记录流播（LunaBox）的版本变更，格式遵循
[Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)（SemVer）。

## [Unreleased]

### Changed

- **删除媒体源改为模态框二次确认**（Kevin 2026-12-09）：原先点「删除」把该行换成
  「确认删除 / 取消」两枚按钮（连点容易误触）。新增通用 `components/ConfirmDialog.tsx`
  （面沿用导入预览的 `.pick-mask` / `.pick-panel`）：标题「删除这个媒体源？」+ 正文点名源名与来源、
  说明「收藏与历史保留、只标为来源不可用、想要需重新导入」，按钮「取消（默认焦点） / 删除（危险色）」；
  遮罩点击 / Esc = 取消，Enter = 确认。
- 新增主题 token `--danger`（深/浅两套），危险按钮改用它 —— `g9_static` 禁 hex 字面量，样式里的颜色一律走变量。

### Fixed

- **APK / iOS 图标是模板占位图**（Kevin 2026-12-09）：`pnpm tauri icon` 只写 `src-tauri/icons/{android,ios}`，
  `tauri android init` / `tauri ios init` 生成的 `gen/` 里仍是 Tauri 模板默认图标，且之后不会被再覆盖 →
  装出来是占位的 T 字图标。新增 `scripts/sync-mobile-icons.sh`：
  · Android：`icons/android/mipmap-*`（含 `anydpi-v26` 自适应）+ `values/ic_launcher_background.xml`
  覆盖进 `gen/android/app/src/main/res/`，并删除模板残留的 `drawable*/ic_launcher_*.xml`；
  · iOS：`icons/ios/AppIcon-*.png` 覆盖进 `gen/apple/**/AppIcon.appiconset/`（与模板 Contents.json 同名）。
  接入点：`release-gh.sh` 的 `--with-android` 分支、`ios.yml` 的 init 之后。
- 已用新图标重打并重传 APK（`LunaBox_1.0.49_arm64.apk`，sha 与 `SHA256SUMS.txt` 一致；解包核对
  `mipmap/ic_launcher_foreground` 与 `icons/android` 同哈希）。

### Fixed

- **发布脚本三处硬伤**（首版发布 v1.0.49 时逐个暴露）：
  1. `bundle.targets` 只有 `app/msi/nsis`（Windows 那两档在 macOS 不产出）⇒ 构建时 `macos/` 下只有 `.app`，
     脚本 `ls -t *.dmg` 抓到了历史遗留的 `rw.*.dmg` 中间镜像（还是 1.0.0 的）当产物上传。
     改为显式 `pnpm tauri build --bundles app,dmg`，并从 `bundle/dmg/LunaBox_<ver>_*.dmg` 取件（排除 `rw.*`）。
  2. token 变量紧跟全角括号（`（tag $TAG）`）被 bash 当成变量名的一部分 ⇒ `unbound variable`，一律写 `${VAR}`。
  3. `python3 -c '…' N="$name"` 里的 `N=` 是 argv 不是 env ⇒ `KeyError`；改用 `env N=… python3`（或 sys.argv）。
  另：重复发布时会清理「同版本但不在本次清单里」的旧资产（如旧的 `_universal` 命名）。

### Fixed

- **ESC 会连整页一起退掉**（Kevin 2026-12-09 踩到）：全局 ESC 判定「有没有弹层」用的是
  `offsetParent !== null`，而 `position: fixed` 的模态遮罩（`.pick-mask` 一族）`offsetParent` 恒为 null
  ⇒ 被当成「没有弹层」，同一个 Esc 既关弹框又顺手把页面退掉。改用 `getClientRects().length > 0`。

### Changed

- **写操作提示条与模式提示条样式统一**（Kevin 2026-12-09）：`.toast`（片库 / 源管理 / 检查更新这些
  `notify()` 文案）从「底部方角条」改为与 `.mode-toast` 完全同一枚药丸 ——
  屏幕正中、`--stage-veil` 底、`radius 999`、14px/600、`10px 18px` 内距、缩放淡入淡出，
  层级 9999；只有停留时长不同（3s，写操作文案更长，1.4s 读不完，动画按 3s 重新铺百分比）。
  实测两者：`radius 999 / bg rgba(7,9,13,.72) / 14px 600 / 高 36 / 中心 (400,257)` 完全一致。

### Changed

- **第三层页面版式与 home 统一**（Kevin 2026-12-09）：新增 `components/PageTopBar.tsx`
  （标题 + 说明在左、动作区居中靠右、关闭钮在最右，度量与 `.home-topbar` 同：一行、40px、gap 14、下留 16）；
  设置页 / 源管理页改用该顶栏，关闭钮从「fixed 到视口右上」改为**顶栏里的一枚**（`PageClose inline`）；
  分组块统一成卡片面（`border 1px + radius 14 + --surface-1`），区块标题统一 15px/600。
- **`btn_update` 有了真实落点**：设置新增 `flow.settings.updateFeed`（关于 → 更新源，只认 http(s)），
  `btn_update` 读它（> 内置常量）→ 取清单 `{latest,url,notes}` → 比较版本 →
  有新版本时把下载地址写入剪贴板（写不进就附在提示里）。未配置时明确提示去设置页填。
  三种状态的文案都实测过：未配置 / 旧版 / 新版。

### Changed

- **home 顶栏重排**（Kevin 2026-12-09 版式定稿）：新增两个容器 ——
  `container_btns`（左上 媒体源/设置/检查更新 + 右上关闭）与 `container_tabs`（四个 tab + **搜索栏**）。
  · 宽 ≥ 900px：同一行，`container_tabs` 左端紧贴 `btn_update` 右侧（实测 gap 14px），关闭顶到最右；
  · 窄于 900px：折两行（角钮一行、tab+搜索一行）。
  角钮不再是 `fixed`，回到文档流（`.page-home` 顶部 padding 随之恢复常规值）。
- **搜索栏入顶栏**：新增 `HomeSearchBox`，检索词直接写 `/?q=`（不跳页）；
  嵌在 home 的 `SearchPage` 隐掉自己的输入行（范围档与提交按钮保留），不再出现两个搜索框。
- **中央提示（toast）统一为「图标 + 4~5 个汉字」**，新增 `state/modeToast.ts` 单一数据源，
  覆盖八种切换：普通模式 / 无痕模式 / 第三态 / 单视频循环 / 列表循环 / 分类列表 / 剧集列表 / 自选列表
  （另含「自然列表」，与自选列表对称）；图标取该模式在按钮上的同一枚符号。
  样式由圆形图标块改为**药丸**（图标 20px + 文案 14px/600）。
- `no-feature-disclosure` 门禁新增第 4 处例外：**toast 标签行**允许写出第三态的名字
  （Kevin 2026-12-09 裁定：切换后必须点名当前状态）。

### Changed

- **tab 视觉分层**（Kevin 2026-12-09）：home 的四个 tab 升为一级导航 —— 14px / 600 / `padding 9px 22px`，
  选中态是**实心强调色药丸 + 反相文字 + 微阴影**；源分栏 `peer-tab` 降到次级
  （12px、描边淡、选中不用实心）；分类块的「查看更多」同步降权。
- **home 顶部让位**：`.page-home { padding-top: 62px }`，固定角钮（top 12 + 40）不再压住 tab 条。
- **无痕 / 隐藏态隐藏「历史」tab**：`HOME_TABS` 按模式过滤，`?tab=hist` 也不再渲染历史栏
  （历史写入本来就被 `canWriteHistory()` 闸掉，这里只是把入口也收掉）。

### Added

- **发布产物加上 Android APK**（Kevin 2026-12-09）：`scripts/release-gh.sh --with-android` 在 mac + dmg 之外
  再跑一次 `pnpm tauri android build --apk --target aarch64`，随后 `zipalign -p 4` → `apksigner sign`
  （keystore 与口令在 `~/.config/lunabox/`，不入仓）→ 上传 `LunaBox_<ver>_arm64.apk`，并写进 `SHA256SUMS.txt`。
  v1.0.49 的 Release 已补上 `LunaBox_1.0.49_arm64.apk`（8.88 MB，v2/v3 签名，versionName 1.0.49）。

### Fixed

- **Android 目标编不过**：`src-tauri/src/lib.rs` 的 `win.unminimize()` 在 mobile 不存在（`E0599`）
  ⇒ 加 `#[cfg(desktop)]`（桌面行为不变）。

### Added

- **上层页面分层露出**（Kevin 2026-12-09）：`/sources` `/settings` 是 home 的上层页面 ——
  在 home 已为播放器让出 52px 的基础上**再让同样的 52px**（内容左缘 104 + 16 = 120），
  背景 `color-mix(bg 74%)` + `backdrop-filter: blur(22px) saturate(1.1)` + 左缘 1px 分隔线与投影，
  下层内容透出来（与「home 覆在 play 之上」同一套逻辑）。
  下层放的是**真的** `<Home embedded />`（`inert` + `pointer-events: none`，纯视觉），
  不是画一张假底 —— 卡片/tab/源名跟着变（实测 48 张卡片在底下）。
  实现：`App.tsx` 新增 `StackedPage`；CSS 为 `.page-stack` / `.page-stack::before` / `.stack-under`。
  下层 home 用 `left: 0`（不是 52）：它自己有 52px 让位，再右移只会露出空 gutter；
  现在 0–52 是 home 的 gutter（正是 play 该露的位置）、52–104 是 home 的内容左缘，三层几何一致。

### Added

- **卡片 hover 动作**（Kevin 2026-12-09）：home 的 tab_main 里视频卡片右上角浮现两枚小圆钮 ——
  **书签 = 收藏**、**加号 = 加入/移出自选**（`flow.favorites` / `custom_list`）；点它们不触发卡片
  （`stopPropagation` + 不长按），点完图标立刻点亮。实现：`PosterCard` 根元素由 `button` 改为
  `div.card[role=button]`（button 里不许嵌 button，长按/点击/键盘自理），新增
  `components/useCardActions.ts` 统一读写两个 store。

### Changed

- **`btn_incognito` 换脚印图标**：Material Symbols `footprint`（960 网格官方 path），
  与模式提示 toast 的图标同一枚（`ModeToast` 的 incognito 也换成脚印）。

### Fixed

- **进 tab 后 home 的菜单全没了**（Kevin 2026-12-09）：`[data-tab]:not([data-tab="main"]) > *`
  的放行名单还是 `home-tools` / `home-tabs` —— 顶栏容器化之后这两个类不再是 `<home>` 的直接子元素，
  于是整个 `.home-topbar` 被 `display: none`。放行名单改成 `.home-topbar`；
  同一条毛病的搜索态规则（`html[data-searching="1"]`）一并修（它会把搜索框自己藏掉）。
- 搜索栏改为**四个分栏都常驻**：在历史/收藏里打字 ⇒ 自动回「浏览」分栏看结果。

### Changed

- **更新源内置**（Kevin 2026-12-09：不给用户填）：`UPDATE_FEED` 指向
  `https://api.github.com/repos/cloud-cottage/lunabox/releases/latest`；
  解析 GitHub Release 的 `tag_name` + `assets[]`，按平台挑产物（macOS dmg/app.zip、
  Windows exe/msi、Linux AppImage/deb），跳过 `SHA256SUMS.txt`；无产物退回 `html_url`。
  设置页的「更新源」输入行与 `flow.settings.updateFeed` 一并移除。
- 新增 `scripts/release-gh.sh`：一条命令把当前版本发成 GitHub Release（构建 → 打包 dmg/app.zip →
  `SHA256SUMS.txt` → 建 Release 并上传；同 tag 幂等，重跑只补传产物）。需要 `GITHUB_TOKEN`。

### Fixed

- **点开第三层时播放卡顿/重新加载**（Kevin 2026-12-09）：根因是 `/sources` `/settings` 做成**路由**，
  路由一切换就把正在播的播放页整棵卸载重挂（重新取址 + 重新建 `<video>`）。
  改成「层」：新增 `state/pageLayer.ts` + `components/PageLayerHost.tsx`，
  在 home 覆层里点入口 ⇒ 只往栈顶加一层（`.page-layer`，z 90），**路径不动、播放实例不重挂、覆层不关**。
  实测：开/关层前后 `document.querySelector('video')` 是同一个元素（打 dataset 标记验证），
  `location.pathname` 恒为 `/play`。
- 退层顺序：ESC / 页面关闭钮都只退**最上面那一层**（层 → 覆层 → 播放页），实测真实按键 ESC 只关层。
- **第二层的露出带**：`.cat-overlay .page-home` / `.stack-under .page-home` 的 `padding-left` 统一为 16px ——
  这两处 home 已经整体右移了 52，`.page` 默认的 `calc(--left-gutter + 16px)` 会造成双重让位（内容落到 120，
  正好被第三层面板盖住）。统一后内容落在 68，52–104 这一条能看到角钮与卡片左缘。

### Fixed

- **第三层出现时第二层不再铺满**（Kevin 2026-12-09）：`.stack-under`（home）从 `left: 0` 改回
  `left: var(--left-gutter)` —— 它保持自己那条 52px 让位，0–52 继续露第一层。
- **第一层是真的画面**：`StackedPage` 在 `getLastPlay()` 有值时于最底层挂一份
  `<Play baseUrn={…} silent />`（`.stack-base`，满屏、`inert`、`pointer-events: none`）；
  `Player` 新增 `silent` 档（音量恒 0，不复用覆层的 `bgVolume` 规则），`Play` 新增
  `baseUrn` 兜底（无 `?urn=` 时用它）。
- **第二层的露出带要看得见**：home 自己没有 gutter 可看，常规 16px 内边距会把内容推到 120
  （已落在面板之下）⇒ 给 `.stack-under .page-home` 单独压到 `padding-left: 8px`，
  内容从 60 起，52–104 这一条能看到角钮 / 卡片左缘。

### Fixed

- **上层页面「看不清」的真因是层序反了**（Kevin 2026-12-09）：`.page-stack::before`（面板）与
  `.stack-under`（下层 home）同为 `z-index: 0`，而伪元素先于子树绘制 ⇒ 下层 home 画在面板**之上**，
  于是无论面板调到 74% 还是 95%，下层卡片都直接盖在设置文字上。
  修法：`.page-stack { isolation: isolate }` + 面板 `z-index: 1` + 页面内容 `z-index: 2`。
- 面板底色定为 **`color-mix(bg 92%)`**（与 home 覆层同档）：近乎不透明、自成一页，
  只留一成不到的透作「下面还有一层」的暗示；`backdrop-filter: blur(26px) saturate(1.12)`、
  左缘 1px 分隔线、`-2px 0 34px rgba(0,0,0,.6)` 投影。截图复核：面板内**无**幽灵文字、**无**亮色块透出。

### Fixed

- **个别 toast 不显示**（Kevin 2026-12-09）：
  1. 同一个模式连点两次，key 没变 ⇒ 组件不重渲染、动画不重播（看起来「没反应」）—— store 增加 `seq`，
     组件按 `seq` 重挂，动画重播（实测连点 seq 1→2→3）；
  2. 播放页此前只有壳级那一份，**元素全屏时壳级叠加层不可见** —— 给 `Player` 加 `overlay` 槽，
     播放页的 toast 挂在 `.player` 子树内（`z 30`）；壳级那份改走 `createPortal(document.body)`，
     且**播放页不再渲染壳级副本**（避免同屏两条，实测 `shellCopy=false`）。
- **toast 层级**：`.shell-mode-toast` 改为 `.mode-toast.shell-mode-toast`（双类）—— 基类在文件末尾，
  单类后写会覆盖定位，导致实测 `computed z` 仍是 7；现在 `position: fixed; z-index: 9999`，
  实测压在首次启动提示等模态之上。

### Fixed

- **无痕切换的 toast 在 select_mode 里看不见**：`.shell-mode-toast` 的 `z-index` 46 < 覆层 70，
  被 home 覆层盖住了 ⇒ 提到 **80**（实测 `z=80`，动画 0→1→0 全程可见）。

### Added

- **`F` 在 home 页也能全屏**（Kevin 2026-12-09）：新增 `state/fullscreen.ts#toggleAppFullscreen`
  （元素全屏 + Tauri 窗口全屏两条通道，与播放器同口径），`App` 的全局键盘处理器接 `F`；
  play 页的 `F` 仍归播放器（`keymap`），输入框聚焦时不抢键。

### Changed

- **`/library`「我的片库」拆散，并进 home 的内置 tab**（Kevin 2026-12-09）：
  home 页现在有四个内置 tab（URL 记在 `?tab=`，默认 `main`）：
  `tab_main`（浏览：搜索 + 源分栏 + 分类块）/ `tab_list`（**自选清单 custom_list**）/
  `tab_favorites`（收藏）/ `tab_histories`（历史，带「上次看到 m:ss」）。
  三个列表栏点卡片一律进 **play 页**（`/play?urn=…`），不再有页内播放器。
  `/library` 路由删除，旧地址一次软着陆到 `/?tab=fav`；启动页选项收敛为 home / 媒体源。
- **home 左上角三枚钮**：媒体源 → 设置 → **`btn_update`（检查更新）**；
  右上角仍是关闭。`btn_update` 读 `__APP_VERSION__` 与更新源比对，
  更新源常量 `UPDATE_FEED` 默认留空 —— 未配置时只回「当前版本 vX（尚未配置更新源）」，
  不伪造「已是最新」的结论。

### Changed

- **home 角钮重排**（Kevin 2026-12-09 三次调整）：**左上**（从 68px 起、避开 logo 簇右缘 56px）
  放 **设置 + 媒体源** 两枚并排（各 40px / 图标 22px）；**右上**只留 **关闭**。
  媒体源入口从右上角移走（此前和关闭挤在一排，观感不好）。

### Changed

- **导轨按钮放大**（Kevin 2026-12-09）：`.rail-btn` 30px → **44px**、图标 20px → **22px**，
  与原来的左下角 home 圆钮同尺寸；中线锚点偏移同步改成 25px（半按钮 22 + 半间隙 3）。
- **移除左下角分类钮**：分类入口现在只有播放窗口导轨上的 `btn_home`。
- **home 右上角改为两枚钮**：媒体源（左）+ **关闭**（右），均 40px / 图标 22px；
  关闭 = 回播放窗口那一条（`backToPlayerTarget`，恒带 `?urn=`）。

### Fixed

- **home 一直提示「还没有导入任何源」**（Kevin 2026-12-09 报）：根因是 runtime 是**懒**初始化的 ——
  `BROWSE_PEERS` 要等第一次取数才把导入的源登记进来，而取消 `/→/category` 跳转后冷启动直接落在
  home，没有任何取数动作去触发它，于是空态永远卡住不刷新。修法两条：
  1. home 订阅 `subscribeSources`，源登记完成即重渲染；
  2. 空源时主动 `listLivePeers()` 触发一次登记，拿到就往重渲染走一步。
  另加一档中间态：**源已导入、runtime 还没登记** 时显示「正在载入已导入的源…」，
  不再误报「没有导入任何源」。嵌入 home 的 SearchPage 在无源时不再自己出整页空态（交给 home 说明）。
- **home 左上角两枚钮顺序**：媒体源在左、设置在右（Kevin 指定互换）。

### Fixed

- **从 home 打开源管理页被覆层压在下层**：`CategoryOverlay` 现在**只在 play 页面渲染**
  （`/play`，或带 `?urn=` 的 `/`）。此前覆层开关是纯内存状态，离开播放页仍为 true，
  于是 `/sources` 被 z-index 70 的覆层盖住。

### Changed

- **强调色换为靛紫蓝**（Kevin 2026-12-09）：`--accent` `#4f7df3` → **`#7c86ff`**，`--accent-strong`
  `#6a94ff` → **`#9aa2ff`**；浅色套 `#2f5bd0/#2449ad` → `#4a55c8/#3a44a8`。
  理由：原宝蓝与 PPP 协议品牌色过于雷同（两个不同仓库，不能撞色），靛紫蓝与 logo 金色是
  经典互补对、辨识度也够。全站主色只改 token，组件一个字未动；右上角「选集 ›」这类**小字**
  改用 `--accent-strong`，深底上更亮一档。

- **列表缓存 TTL 10 分钟 → 24 小时**（Kevin 2026-12-09，与详情同档）：舞台 / 分区 / 分类页 / 分类索引
  共用 `LIST_TTL_MS`。口径不变的部分：TTL 只决定「要不要后台刷新」，过期仍按 SWR 先渲染旧值，
  7 天后才当不存在。

### Fixed

- **换片 / 换集后不自动播放**（Kevin 2026-12-09）：两处一起修。
  ① 宿主 `play()` 在媒体尚未挂载时会被静默丢弃 ⇒ Player 增 `pendingPlay` 意图，
  `MANIFEST_PARSED` / `loadedmetadata` 一到就补播；
  ② 自动播原来只认 `?urn=` 直达 ⇒ 改成按**身份 `urn` 变化**触发（翻页 / 选集 / 点卡片都算），
  并新增 `streamUrn` 闸：地址必须属于当前身份，避免拿上一条的地址起播；
  首帧仍保持「非直达不自动播」的老手感，且尊重设置项 `autoplay`。

### Fixed
- **分类页每次进 APP 都要重新加载**（Kevin 2026-12-09）：分类**索引**（`categories()` 的跨源合并结果）
  之前只存在内存里，冷启动必然对每个源再取一次分类表。现在按「参与聚合的 peer 集合」落 IndexedDB
  （`v1:cats:<peers>`，10 分钟 TTL + SWR：命中即渲染、过期给旧值并后台刷新），源增删/启停换 key。
  分类页内容本身（`v1:cat:…`）与舞台 / 分区 / 详情沿用原缓存，冷启动首屏不再等上游。

### Added

- **全局 `Esc` = 关掉最上层的那一页**（Kevin 2026-12-09）：优先级
  `home 覆层（select_mode）→ 子页面（/sources /settings /library）→ home 页`；
  play 页**不拦**，交回播放器（`Esc` = 退全屏，仍由 `Player/keymap` 处理）。
  有打开的弹层（分集面板 / 右键菜单 / 范围弹层 / 合并源选择 / logo 菜单 / 抽屉，判据是
  可见的 `[role=dialog]` `[role=menu]`）时先让给弹层，不会顺手把整页关掉。

### Fixed

- **home 右上角关闭钮点了没反应**：`select_mode` 下 home 是覆层，URL 本来就是 `?urn=…`，
  再 `navigate` 同一地址是空操作。现在关闭钮先判覆层：**覆层开着 ⇒ 收回覆层**，否则才回播放窗口那一条。

### Added

- **页面重命名与两大模式**（Kevin 2026-12-09 定稿）：
  原「分类页」= **home 页面**（路由 `/`），原「播放器页」= **play 页面**（路由 `/play`；
  `/?urn=…` 作为老地址兼容仍直接进播放窗口）。`/category`、`/search` 两个地址**删除**
  （未知路径一律 replace 回 `/`），启动页选项收敛为 home / 片库 / 源管理，存量值自动归一。
  两个状态：**play_mode**（home 未打开 = 纯播放）、**select_mode**（home 已打开 = 覆层）。
- **左侧导轨以画面垂直中线为原点**，锚点按钮改为 `btn_home`：三组绝对定位
  （`.rail-above` 底边贴中线 / `.rail-home` 骑在中线 / `.rail-below` 顶边贴中线），
  所以「某个按钮不显示时上方按钮下落补位」是 CSS 自动行为。
  · play_mode 从上到下：`btn_last` → `btn_view_status`（仅 nature）→ `btn_list_status` → **`btn_home`** → `btn_next`
  · select_mode 从上到下：`btn_incognito` → **`btn_home`**（关覆层回播放）
- **home 页内就地搜索**：`<SearchPage embedded />` 嵌在 home 顶部（保留范围三档 / 历史 20 条 /
  合并卡全部能力），检索词写在 `/?q=` 上、不跳页；有词时 `<html data-searching=1>` 让 home 的
  分类块整体让位。原有 `/search` 页面不再单独存在。
- **媒体源入口搬到 home 右上角**（原左上角簇里那枚删除）；无痕开关移到 select_mode 导轨，
  左上角簇**只剩 logo**（单击仍开二级菜单）。

### Added

- **左侧 52px 窄条 = 全局页面版式**（Kevin 2026-12-09 定稿）：抽出 `--left-gutter: 52px`，
  分类覆层与 `.page`（源管理 / 搜索 / 片库 / 设置）共用同一值；页面内容从 `52 + 16 = 68px` 起
  （那 16px 用来避让左上角那簇圆钮 12+44=56）。以后新页面只要用 `.page` 就自动是这个口径。
- **页面右上角圆形关闭钮** `components/PageClose.tsx`：30px 圆形、无底色、常态 `opacity .42`、
  悬停 `.95`，与导轨按钮同一族；`position: fixed` 常驻右上角（页面滚动也够得着）。
  四个页面各配一枚（`sources-close` / `search-close` / `library-close` / `settings-close`），
  点击回**播放窗口那一条**（`backToPlayerTarget`：有记录回刚才那条，否则播放窗口默认条目；
  裸 `/` 会被路由重定向到分类页，所以恒带 `?urn=`）。

- **自选播放列表的「加入」入口**（Kevin 2026-12-09，A+B）：详情抽屉标题行加一枚**加号**按钮
  「加入自选 / 移出自选」（书签图标仍是收藏，两个动作分开）；分类页**长按卡片**（概览横滑与网格都算，
  550ms）弹出上下文菜单，可加入/移出并显示当前条数；长按触发后那一次点击被吞掉，不会同时进播放。
  共享实现 `components/CustomListMenu.tsx`（urn 口径与 `useOpenItem` 一致）。
- **播放窗口导轨定稿**（Kevin 2026-12-09 修版）：
  - `btn_back` → **`btn_last`**，图标改 `arrow_upward`，功能仍是「返回上一个播放」；
  - 新增 **`btn_next`**（`arrow_downward`，播放下一条），固定在这一列最下方 ——
    `btn_view_status` 显示时在它正下方，隐藏时落在 `btn_list_status` 正下方；
    `btn_next` 走 `pickNext(loop="list")`：手动点击就是要往下走，不受单视频循环影响；
  - 删除底部文案「双击 ↑↓ / 滚轮切换作品」与两侧上下箭头按钮（滚轮 / 双击 ↑↓ 快捷键照旧），
    连带清掉 `.stage-bottom` / `.stage-tools` / `.stage-step` / `.stage-meta` / `.stage-title`
    等一整组死 CSS。

- **播放清单三态 + 播放窗口改版**（Kevin 2026-12-09 规格）：
  - `list_status`：`nature` 自然播放列表 / `custom` 自选播放列表，`btn_list_status` 二态切换；
  - `view_status`：`genre` 类视图（默认）/ `series` 集视图，`btn_view_status` 二态切换，
    **仅 `nature` 时显示**（自选列表没有同类/剧集之分）；
  - `loop_status`：`single` 单视频循环 / `list` 列表循环，控制栏 `btn_loop_status` 切换；
  - **播完自动续播**（`state/nextPick.ts` 纯函数判定）：单循环重播；自然+类视图 → 同类下一个；
    自然+集视图 → 下一集，**最后一集播完自动切成类视图并接着播同类下一个**；
    自选 → 按添加顺序取下一条（环形）。
  - 自选播放列表存储 `flow.customList`（顺序 = 添加顺序，按 `addressKey` 去重）。
  - **UI**：左侧正中竖排导轨 `btn_back`（原「◀ 上一个」移植，原按钮删除）/ `btn_list_status` /
    `btn_view_status`，常态 `opacity .38`（弱化，悬停 .92）；
    「计数 + 第 k/n 集 + 标题 + 选集」从底部正中移到**播放窗口右上角**；
    导轨与信息块在 `.player` 子树内 ⇒ 元素全屏可见，并随 `[data-fs-reveal]` 与 chrome 同隐同现；
    分类覆层（PiP）时两者自动隐藏。

### Added
- **备用域名真正接进运行时**（Kevin 2026-12-09，A+B+C 三件）：
  - **A 持久化**：`SourceEntry.mirrors` 收 URI 的 `m=` + 文档自带 `mirrors`（去重、去尾斜杠、只留 http(s)），
    导入即落盘；`normalize()` 读盘白名单同步放行（否则刷新一次就丢）。
  - **B 数据层重试**：`data/mirrorFetch.ts` 包住 `netFetch()` —— 主站不可达（连不上 / 403 / 429 / 5xx）时
    用镜像域名重试**同一条 path+query**（代理形态只改 `u=`，会话级 `t=` 不动），命中即用镜像响应；
    数据域一并进健康账本（identity `data|<peerId>`），退避中的镜像沉底但不删。
  - **C 播放候选派生**：`data/mirrorCandidates.ts` 按「镜像域名 + 原 path/query」派生同路径候选，
    追加在原候选之后（主地址仍排最前），再统一按域名健康度排序。

### Added
- **ppp 链接弹出即落「源管理」页**（Kevin 2026-12-09）：导入类深链（`ppp://c|d|…`）一到达就切到
  `/sources`，取数与校验期间用户就在这页等着、装完直接看到结果；条目播放类深链（`ppp://<字母>/…`）
  仍落到播放窗口。

### Added
- **备用域名按域名退避（A 版，Kevin 2026-12-09）**：媒体失败只记 `(地址身份, host)`，
  阶梯 **5s → 15s → 60s → 5min**，一次成功即清零；候选按域名健康度排序（**退避中沉底但不删**）。
  只有**所有候选域名都在退避里**才升级成源级提示「该源所有地址都不可用（Ns 后可试）」，
  其余情况照常切下一条、不拿熔断糊弄人。域名健康度在无痕 / 隐藏态**也落盘**
  （只含域名与成败时间，不含任何内容标识）。

### Added
- **播放链路留痕**（`state/appLog.ts`）：`click <urn>` / `target <urn> · ready=` / `playback <urn> → N 条`
  / `playback-fail` / `media attach`，与深链共用 `~/Library/Logs/LunaBox/deeplink.log`。
  release 包没有 devtools，「点了没反应」这类真机问题此前无从取证。

### Fixed

- **浏览器里点 ppp 链接，播放器窗口顶到最前**（Kevin 2026-12-09）：macOS 的 `open ppp://` 只把 URL
  投给已在跑的实例，**不保证激活窗口**（被浏览器盖住 / Cmd+H 隐藏 / 最小化 / 在别的 Space 都不回来）。
  深链到达时在 Rust 侧做 `unminimize → show → set_focus` 三连。

### Fixed
- **删掉的源装不回来**（Kevin 2026-12-09：「我刚删掉，却无法导入，提示已经有此媒体源」）：
  `knownPeerIds()` 把 `flow.hppSources`（L1 脚本载荷缓存）的键也算「已存在」，而删源只写墓碑
  不清缓存 ⇒ 永远判重复。改为**墓碑优先**（注册表说删了就不算已知）；
  同时删源时真清缓存：新增 `forgetHppSource()`（清 `flow.hppSources` + 摘 runtime peer + 摘
  `BROWSE_PEERS`），不再靠「停用态占位」。

### Fixed
- **分类页点卡片不改片**（Kevin 2026-12-09）：URL 变了、标题变了，画面还是上一个。两个根因：
  1. `overrideReleased` 一旦被「选集 / 翻页」置真，后续 `?urn=` 永久失效 —— 以前从分类页进播放会重挂
     `Home`（闸自然归零），覆层常驻后不再重挂，于是点卡片只改地址；(现改为**查询串 urn 一变就重新钉住**)
  2. 播放器装载只认 `stream` 字符串，两条内容返回同一 URL 就被判成「没变」；(新增 `mediaKey={urn}`，
     **身份变则重挂媒体**)
  另外**换作品时线路 / 分集下标归零**（覆层常驻前靠重挂天然为 0，现在按 `baseUrn` 显式重置），
  否则会带着上一部的第 N 集进新作品。

### Added

- **分类覆层（画中画）**：播放窗口里点左下角主图标 ⇒ 分类页铺满、播放器缩成右下角 PiP 继续播；
  点 PiP / `Esc` / 再点主图标收回，视频不重载、不断音。URL 不变（`/category` 仍是独立页面，
  没在播时点主图标还是走它）。
  - PiP 尺寸按**视频方向**分版式：横屏 `clamp(240px,26vw,380px)`·16:9；竖屏 `clamp(130px,14vw,190px)`·9:16；
  - 内容让位方式为**底部留白**（按方向用 `--pip-w` 推算），不再预留右侧整列（实测会抽出一片空白）；
  - **屏幕方向**也参与决策：竖屏屏幕下分类页降列（横滑轨道 4→2 卡位、网格 4→2 列），
    PiP 同步缩小；PiP **始终贴右下角**；
  - 覆层期间播放器快捷键整表挂起（方向键 / Space / F 归分类页）；
  - 从覆层里选片 ⇒ 覆层自动让位、直接进播放。
- **设置项「背景播放音量」**（0–100%，默认 40%）：覆层打开时 `video.volume` 降到该比例，
  关闭即回 1.0；写进 `flow.settings.bgVolume`，跨重启沿用。
- **Linux 构建**：新增 `.github/workflows/linux.yml`，tag 推送即产出 `.deb` + `.AppImage`（artifact `LunaBox-linux`）。

### Changed

- **删掉播放画面左上角的「当前源 / <源名>」角标**（Kevin：保持界面清爽）；`.stage-sources*` 样式一并移除，
  原本让位给它的「分区标题」上移到 `top: 12px`（仍从 `left: 68px` 起，不与左上角导航簇相交）。

### Added

- **深链导入的可见落点**：装完（或判定「已存在」）后自动跳到源管理，**滚动并高亮**那一行 2.6 秒。
  之前只因「重复」而界面几乎无变化，容易被读成导入失败。`InstallSummary` 增 `okIds` / `dupIds`。
- **深链日志带时间戳**（`[deeplink <epoch-ms>]`）：能分辨「事件没到」与「到了但判定重复」。

### Fixed

- **`ppp:` scheme 抢注**：macOS LaunchServices 里曾有 6 个 LunaBox 声明 `ppp:`（废纸篓里的、DMG 卷上的、
  旧仓 `liubo` 的、universal 构建的），一键导入可能被路由到已删除/无窗口的副本 ⇒ 表现为「点了没反应」。
  已逐个 `lsregister -u` 反注册，只保留当前包并 `-f -R` 重新注册。
- **源注册表变更广播**：装源（深链 / 导入面板 / 首启种子）后，正停在「源管理」页也会立刻看到新源，
  不必再手动刷新。根因是装完的 `navigate("/sources")` 在已停留时为空操作，页面不重新 mount。
  写入口（`upsertSource` / `removeSource` / `setSourceEnabled` / 首次 `ensureSeeded`）统一广播
  `flow:sources-changed`，`/sources` 用 `subscribeSources()` 订阅后即时重读。
- **chrome 自动隐藏（窗口态 + 全屏同一套）**：播放中 3 秒不动鼠标 ⇒ 控制栏 / 舞台底部 /
  四角图标一起收起；指针一动（或处于起播·收尾窗口、暂停、`ended`、悬停控制栏）⇒ 一起浮现。
  从未起播时常显，不会出现「刚进页面连导航都没有」。
- **全屏只留主图标 + 控制栏**：左上角那簇（logo / 源管理 / 无痕）在全屏一律不显示；
  主图标 = 左下角分类钮（指向分类列表），全屏时抬到控制栏之上并随 `[data-fs-reveal]` 同进同退。
- **控制栏播放/暂停改实心**（Material Symbols `fill1`），与中央三态同一图标族。
- **中央控件三态（取代蓝色「开始播放」文字按钮）**：**停在开头 = play 三角**、
  **中途暂停 = pause**、**播完 = replay**，播放中不显示（第一/第三态按**播放位置**分，
  不按「是否起播过」分，于是自动起播后再暂停不会误落成 play）；一律半透明圆形 Material Symbols
  图标（`opacity .6`、悬停/聚焦提亮到 1、无背景无边框），点它分别对应起播 / 继续 / 从头重播。
  播完不再自动连播，停在本集片尾，播完态纱帘压到 18% 让最后一帧透出。
- **换片必定换视频**：换内容身份时先清掉上一条的播放地址、且**详情未到不取址**
  （避免拿没有 `#episodeId` 的半成品 urn 打出 `EPISODE_NOT_FOUND`）；播放器随之解绑旧媒体。
  修掉 Kevin 报的「计数/标题变了、画面还是上一个在放」。
- **锁定态不再被浏览器原生键绕过**：键位判定抽成 `planKey`，**属于播放器的键先
  `preventDefault` 再判权限**；锁定后 Space / ↑↓ / C / E 等只吞掉默认行为、不执行动作
  （原实现先 return 后 prevent，浏览器据此对聚焦的 `<video>` 执行原生 play/pause）。
- **左侧整条侧边都是唤出热区**：全屏时指针进入 `.player` 左边缘 120px 内即唤出控制栏
  （原口径只有左下角 160×160）；判定走根节点 `pointermove`、热区元素 `pointer-events:none`,
  所以点画面左侧仍照常播放/暂停（不吞手势）。
- **全屏控制栏自动显示窗口**：**起播窗口（start window，起播后 0–3s）**与**收尾窗口（end window，距结束 ≤3s）**
  自动显示菜单图标；其余时间全屏只靠**热区唤出（hot-corner reveal，左下 160×160）**，离开热区 2s 宽限收起，
  悬停控制栏常驻，暂停即显示，`ended` 后保持到下一次播放，退出全屏恢复常驻。
- **ESC 退出全屏（双路修复）**：锁定态不再连带禁用全屏键；退出通道同时覆盖元素全屏与 Tauri 窗口全屏
  （原实现只走 `document.exitFullscreen()`，从窗口全屏进入时 ESC 完全无反应）；`requestFullscreen()` 失败
  给出「当前环境不支持全屏」OSD，不再静默吞掉。
- **节目清单本地持久缓存**：IndexedDB 优先（→ localStorage → 内存）＋ stale-while-revalidate，列表 10 分钟、
  详情 24 小时、离线兜底 7 天；源增删改/启停整份失效；LRU 300 条 / 20MB；无痕态不写盘、缓存前清洗
  URL 与签名参数。再次查看列表不再每次重新拉取。
- **导入地址镜像调度（ppp 0.3.0 `m=` 契约，兼容 0.2.x）**：候选顺序 `src → URI mirrors → 文档内 mirrors`，
  每个候选独立走「2xx → JSON → 长度 → sha256」才采用；主 src 不符仍是可覆盖的 `hash-mismatch`，
  镜像不符只记「镜像失效」并继续；全失败报 `upstream-error` 且列出试过的域名；
  `(addressIdentity, host)` 健康度按 1min→5min→30min→1h 退避调序（不跳候选）；有 mirrors 无 sha256 直接拒导。
- **Windows 安装包**：新增 GitHub Actions `windows-latest` 构建（`.msi` + NSIS `.exe`），`workflow_dispatch`
  或推 `v*` tag 触发；产物在该次 run 的 Artifacts 里下载。`bundle.targets` 增 `msi`/`nsis`
  （与各平台原生类型求交，macOS 仍只出 `.app`）。
- **跨平台落盘修复**：深链日志改 `%LOCALAPPDATA%\LunaBox\logs\deeplink.log`（Windows 无 `HOME`）；
  截图目录改 `app.path().picture_dir()`（原实现 Windows 上 `HOME` 直接报错，截图整条挂）。
- **翻页单序列**：同一作品内先按集翻（1..n），最后一集再翻才跳到作品池下一条（OSD「▶ 下一部」）；
  `?urn=` 降级为「初始定位」，用户一导航就不再钉死舞台（原实现舞台恒锁在深链条目上，翻页全哑）。
- **返回上一个**：`◀ 上一个` 按钮 + `Alt+←` / `Backspace`，按集回退、可连退，内存栈上限 20。
- **亮度持久化**：写进 `flow.settings`，跨集 / 跨作品 / 重启沿用；不再随 urn 变化归零。
- **全屏时隐藏首页底部功能条**：「全屏」两种都算 —— `F` / 双击画面的**元素全屏**，以及 macOS 绿灯的
  **窗口全屏**；进入后只藏舞台底部（标题 + 上一条/下一条 + 「双击↑↓切换作品」提示），
  侧栏与顶部信息行（当前源/分区/更多信息）照旧可见，退出全屏即还原。
- **播放中选集（照 HGhub 形态）**：两处入口共用一个面板 —— 舞台标题行 `选集 · 共 N 集 ›` 文字链接、
  播放器控制栏「选集」按钮，均只在当前线路 **>1 集**时出现；面板渲染在播放器子树内，元素全屏里也能选。
- **选集键位**：`E` 开关分集面板，`PageUp` / `PageDown` 上一集 / 下一集（**两端夹住、不循环**，到边界给一条「已是最后一集/第一集」OSD 提示；
  当前线路 ≤1 集时三键不接管、不吞键），面板打开时 `Esc` **只关面板、不退全屏**。
- **导航改为四角图标（取消侧栏）**：左上竖列三枚圆钮 —— LunaBox logo（单击开合二级菜单：搜索 / 我的片库 / 设置，
  **隐私态下菜单只留「搜索」**）→ 媒体源管理 → 无痕 / 退出无痕两态切换（`aria-pressed` 表态）；
  左下分类钮在分类页展开**分区切换面板**（全部 + 各分区），选中即收面板、页内只渲染该分区网格并回到页顶，
  钮的 `aria-pressed` 兼做当前分区指示，不在分类页时点击先跳分类页；侧栏样式与 `flow.sidebar` 存储一并删除。
- **取消首页：启动页 = 分类页**：`/category` 成为启动落点，未知路径一律重定向到 `/category`；
  裸 `/`（无 `?urn=`）重定向到启动页，**带 `?urn=` 的 `/` 仍是独立播放页**（不进启动、不进任何菜单，
  卡片点击照旧跳过去播）；存量 `startup: "/"` 归一为 `/category`。
- **图标套组换 Google Material Symbols（Outlined，24dp）**：`src/icons.tsx` 的 32 个图标全部改用官方
  path 内联（960 网格经统一 transform 映射到 24 视图），导出名与 `className` 契约不变、调用侧零改动；
  不引字体、不引外链，新增 `IconEye`（`visibility`，给「退出无痕」）；仓根新增 `THIRD_PARTY_NOTICES.md`
  （Apache-2.0 归属，path 数据逐字保留官方原样）。

### Changed

- **依赖切到 npm 上的 `@ppp0/{core,runtime,hpp-bridge}@^0.2.1`**：不再需要 `file:../ppp` 路径依赖，
  公开仓 clone 即可构建；`.npmrc` 只为该 scope 指定官方 registry（国内镜像滞后）。
- **iOS 出包改由 GitHub Actions**（`.github/workflows/ios.yml`）：推 `v*` tag 或手动触发，
  产出未签名 IPA；不再需要任何 secret。
- **地址身份按 `addressIdentity` 收口**：评级字母不参与身份（`ppp://a/…` ≡ `ppp://u/…`），
  收藏 / 历史 / 播放进度去重不再因换字母产生副本；进度键迁移时兼容读取旧键。
- **导入预览补协议标签**：`L0 静态 JSON` / `PPP 插件（远程代码）` / `HPP 模块（远程代码）`，
  与来源域名、风险等级一起构成导入前必须可见的三要素。
- 该能力不在任何文档/文案/注释里被标注（三处必要告知除外），并加回归门禁防回潮。
- **`⌘K` / `Ctrl+K` 落点改为「跳搜索页 + 聚焦页面搜索框」**：侧栏取消后不再有全局搜索框，
  Shell 跳 `/search` 后派发 `flow:focus-search`，由搜索页在路由落定后聚焦输入框（判据：`path=/search`
  且 `activeElement` 的 `data-testid=search-input`）。
- **分类页去掉页标题**：删除 `<h1>分类</h1>` 且不写任何替代标题 —— 它是启动页，开屏即内容。
- **设置页「启动后打开」项改为 浏览 / 搜索 / 我的片库**：删「首页」一项，默认仍是 `/category`。

### Fixed

- 源管理页不订阅状态变化：切换状态后列表停在旧集合，需跳页才更新（现与首页/分类页同口径即时生效）。
- 深链导入的 `sha256` 校验与抓取失败彻底分离：响应不可用归 `upstream-error`（不进哈希比对），
  内容被替换才是 `hash-mismatch`（默认阻断、可显式覆盖）。

## [1.0.0] - 2026-12-06

**首个正式对外发布版本**（macOS + Android + iOS 未签名 IPA）。播放、寻址、分享、隐私四条主线收口。

### Added

- **键位与鼠标全量对齐**（PotPlayer 习惯）：`Space` 播放/暂停、`Esc` 只退全屏、`F` 全屏、
  `←/→` ±5s、`Ctrl+←/→` ±30s、`M` 静音、`C`/`X`/`Z` 加速·复位·减速、`↑/↓` 亮度、
  **连续双击 ↑/↓ 换片**；画面左键单击播放暂停、双击全屏、右键菜单
  （播放/全屏/静音/倍速/截图/字幕提前延后）、进度条拖动、缩略图预览、字幕同步、截图。
- **ppp v1.0 字母地址**：地址层收敛到 `src/ppp-addr.ts`，条目 `ppp://<字母>/<peerId>/<itemId>[#ep][?params]`、
  导入 `ppp://<字母>?src=…`；字母由 `sha256(identity) % 2` 确定性选取，成人内容用 NC-17 字母。
- **分享链接**产出带评级字母的完整地址（成人条目落在 `u`/`v`）。
- **分类页条目可点开直接播**：横滑预览卡与网格卡都可点，落到首页播放器并自动起播。
- **首页默认舞台随机**：在「当前模式可见的源」候选池（每分区前 3 条、按 urn 去重）里随机挑一条。
- 本地媒体代理的 Rust 侧 `proxy_fetch` 命令（绕开 WebView 对 `fetch` 的限制）。

### Changed

- **首页 `?urn=` 直达以被点条目为准**：详情、舞台标题/封面、线路/分集、播放地址全部跟随该地址
  （早前只有详情跟随，播的仍是默认条目）。
- **ppp v1.0.5 评级三档**：`hpp` 第三方模块恒 NC-17（即使 `meta.mature=false`）、`ppp` 原生插件看
  `meta.mature`、L0 看文档 `peer.mature`；客户端**只收紧不放宽**，行级成人判定统一由 `tagAdult()` 收口。
  同时**接受 `ppp` 原生插件**（v1.0.5 更正：它与 `hpp` 同加载路径，不再是 `UNSUPPORTED`）。
- 成人内容不再提供「关闭成人内容」入口：告知义务落在导入确认弹窗；成人源默认不显示
  （无任何常驻提示）。
- 侧边栏折叠与隐私模式彻底解耦（切换无痕不再自动收起侧栏）。

### Fixed

- 分类点选后播放的仍是首页默认视频（`?urn=` 覆盖未贯穿到播放地址；且舞台条目与详情互相自激）。
- 代理链路 Referer 只能经 `&r=` 传（`<video>`/HLS 分片设不了自定义头）。

### License

- **许可证改为 `AGPL-3.0-only`**（原 CC BY-NC-SA 4.0）。OSI 认可的开源许可：允许商业使用；
  分发衍生作品**或以网络服务方式提供**时，须以同许可公开对应源代码并保留版权与免责声明。

### Known limitations

- macOS 构建**未做 Apple 公证**（无开发者证书）：首次打开需右键 → 打开，或
  `xattr -dr com.apple.quarantine /Applications/LunaBox.app`。
- Android：首次构建 arm64-v8a APK（自签名、侧载），未做真机回归；全局热键与 `~/Pictures` 截图目录在移动端降级（截图落应用数据目录）。
- iOS：提供**未签名** IPA（arm64 / iOS 15.0+），需自签后侧载；签名与 TestFlight 待 Apple 开发者账号。

## [0.2.1] - 2026-12-05

播放链路端到端打通，并把「演示数据」从生产路径彻底剥离。

### Fixed

- **播放取不到地址的根因**：集地址 urn 的 fragment 必须是 `episodeId` 本身（`ppp://peer/item#e1`），
  早前拼成 `#main-1`（带线路前缀/序号）导致 runtime 查不到分集 ⇒ streams 为空 ⇒ 前端把空地址
  发给代理 ⇒ 表现为 `403 Forbidden`。修正后真机实测：可播放、可拖动、可变速。
- 播放地址为空时不再请求代理（此前会发出 `?u=` 空串并得到误导性的 403）；代理对空上游回 400。
- 代理 `/healthz` 补 CORS 头（WebKit 缺头即判 `TypeError: Load failed`，会把「代理通着」误读成「连不上」）。
- 导入的 L0 源文档落盘 `flow.l0Sources` 并在启动时恢复；历史遗留「只有元数据没文档」的源按 `origin` 自愈重抓，
  修掉「导入完刷新就消失 / 搜不到」。
- 历史版本 seed 的演示源在模块加载时清除（只清 `demo: true` 且 `importedAt<=0`，真实源不动）。

### Changed

- **生产档零演示**：`VITE_FIXTURE` 编译期隔离；出厂不内置任何源，四页均为空状态 + 「去源管理导入」引导。
  QA 门跑前自动 `export VITE_FIXTURE=1`。
- 导入成功后自动切到「已导入源」数据档（此前默认内置演示档，导致导入的源全站不可见）。
- 设置页数据档文案改为「内置演示 / 已导入源」；版本号改为从 `package.json` 注入并显示构建时刻。
- 源管理页支持手工填写 `ppp://` 导入地址，与网页一键导入共用同一条管线。
- 无痕模式新增眼罩图标常驻入口（折叠态可见、带选中态）；快捷键定稿为 `Ctrl+Q` / `Ctrl+N` 只读展示，
  自定义快捷键列入后续版本。
- 仓库更名为 `cloud-cottage/lunabox`（本地目录同步）。

### Known limitations

- 运营商专网源（如中国移动 IPv6 IPTV `[2409:…]`）在非对应网络下不可达，界面报 `HTTP 502 · 上游不可达`
  并附原因说明。

## [0.2.0] - 2026-12-04

首个可用版本：桌面壳、界面六页、两档数据源与 9 道验收门全部就位。

### Added

- 首个可运行的桌面壳（Tauri 2）与本地媒体代理，首页是沉浸式播放舞台，无播放时给「开始播放」入口。
- 统一播放器控制栏：播放/暂停、可拖进度、音量/静音、倍速、字幕、全屏；闲置 3 秒淡出、鼠标或按键回显。
- 详情抽屉（桌面从右侧滑出并让出视频宽度，不做独立详情页），含线路、分集、候选流与来源标记。
- 续播：按 `ppp://` 地址记忆播放进度，返回后可继续观看。
- 分类页：源分栏 + 分类横滑预览 + 全部网格（子分类 / 排序 / 游标分页）。
- 搜索页：单源 / 多源 / 综合三档范围、本地历史（≤20 条、去重置顶、可清空）、综合模式合并卡标来源数。
- 片库、源管理与设置页；成人（`gray`）源默认关闭并需二次确认。
- 数据门面 `src/data`：界面层与数据源之间的唯一切换点，fixture / runtime 两套实现可切换，
  开关在设置页（`flow.settings.dataSource`，默认 `fixture`）。
- 两档数据源接入：L0 `ppp-static` 静态 JSON 与 L1 `hpp` 单文件 JS 插件，共用同一套 PPP View，双源共存。
- 封面 AES-CBC 解密与熔断观测（设置页「网络」组的诊断读数与「清空熔断与缓存」入口）。
- 9 道可重跑验收门：`bash qa/run-all.sh` 一条命令起服务、逐门跑、出汇总表并清理现场。
- 真媒体解码链路测试夹具：10 秒真 HLS 清单、支持 Range/206 的静态上游源与播放页。
- 打包开启 app bundle 并补齐 macOS / iOS / Android 图标，产物为 `LunaBox.app`。

### Changed

- UI 不再直接引用内置夹具，全部改从 `src/data` 取数据，切换前后各页面行为逐项一致。
- 应用英文名统一为 LunaBox（此前中英文名混用），纯命名调整，不改口径与数字。
- release 构建默认不编译性能探针，安装包由 13.99MB 降到 8.58MB（−38.6%）。

### Fixed

- 详情抽屉与播放页的视觉问题，续播进度恢复更稳定。
- 页面加载与切换过程中的闪烁。
- runtime 档下空分栏不再残留占位内容。

### Security

- 本地媒体代理只监听 `127.0.0.1` 随机端口，每个请求必须携带 token，缺失或不匹配直接 403。
- SSRF 基础防护：仅放行 http/https，拒绝字面内网、回环地址与 `localhost` 主机名（开发场景可显式放开）。
- m3u8 主清单与分片 URI 全部改写为经本地代理的地址，播放链路不出 WebView 直连上游。
- 上游请求头走白名单（Range / Accept），UA 与 Referer 由原生层专用通道注入，第三方脚本不可篡改。
- 成人（`gray`）源默认关闭、启用需显式二次确认；`forbidden` 源永不调度，用户手动启用也拒绝。
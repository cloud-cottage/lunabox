# 流播（lunabox）9 道验收门 · QA 脚本

把上一任跑通的 9 道探针固化成可重跑脚本。**只读验收，不改业务代码**：
所有脚本都在 `qa/` 下，不碰 `src/**`、`docs/**`、`src-tauri/**`、`package.json`。

---

## 1. 怎么跑

```bash
# 一条命令：自起 vite + headless Chrome → 逐门跑 → 汇总表 → 按 PID 清理并断言
bash qa/run-all.sh                        # 默认 --port 5304 --cdp 9344
bash qa/run-all.sh --port 5305 --cdp 9345

# 单独跑某一门（自己已有 vite / Chrome 时）
pnpm exec vite --port 5304 --strictPort &
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --headless=new --remote-debugging-port=9344 --user-data-dir=qa/.chrome about:blank &
python3 qa/gates/g3_fade.py --base http://127.0.0.1:5304 --cdp 9344
```

* `run-all.sh` 用 `python3 -c 'os.setpgrp(); exec …'` 起进程，拿到的是**进程组 leader 的精确 PID**，
  收尾 `kill -- -PID` 整组，再按「`lsof -nP -iTCP:$PORT -sTCP:LISTEN` 与
  `pgrep -f remote-debugging-port=$CDP` 必须返空」断言，没退干净就 SIGKILL 兜底并报 `CLEANUP FAIL`。
* 每道门自己 `set_viewport` + `storage_reset`（清 `flow.*` 再重载），**互不依赖前一门的残留**。
* Chrome 启动带 `--autoplay-policy=no-user-gesture-required`：G2 的 Space 播放断言需要它兜底
  （被策略拦下时门内会先静音重按一次，读数里记 `autoplay_rescue`）。

### 输出与退出码

每道门打**一行**：`PASS|FAIL|SKIP <gate> <关键读数>`，退出码 `0/1/2` 对应三态。

| gate 文件 | 门 | 退出码语义 |
|---|---|---|
| `gates/g1_route.py` | 路由 | 0 通过 / 1 失败 / 2 环境缺失（CDP 连不上） |
| `gates/g2_keys.py` | 播放器快捷键 | 同上；媒体拿不到也是 2 |
| `gates/g3_fade.py` | 控制栏淡出/回显 | 同上 |
| `gates/g4_drawer.py` | 详情抽屉 | 同上 |
| `gates/g5_search.py` | 搜索范围/历史/合并卡 | 同上 |
| `gates/g6_source_switch.py` | 切源无残留 + 分页 | 同上 |
| `gates/g7_favorites.py` | 收藏/片库/源停用联动 | 同上 |
| `gates/g8_overflow.py` | 375 横向溢出 | 同上 |
| `gates/g9_static.py` | 静态红线（hex / 禁词） | 不连 CDP，仍收 `--base/--cdp`（忽略） |

`run-all.sh` 末尾退出码：`0` = 九门全 PASS（SKIP 不算失败），`1` = 有 FAIL / 起不来 / 清理不干净。

---

## 2. 每道门验什么（判据 = 上一任实测读数）

> 读数基线日期 2026-12-04；**基线写在各脚本 docstring 里**，断言只取「行为」，不取易变的绝对值。

### G1 路由 `g1_route`
* 六条路由 `location.pathname` 与页面标记一一对应：`/`→`stage|home-empty`、`/category`→`page-category`、
  `/search`→`page-search|search-player`、`/library`→`page-library|library-player`、
  `/sources`→`page-sources`、`/settings`→`page-settings`（兜底看 `h1.page-title` 是否含「设置」）。
* ⌘K（Meta+K）后 `activeElement` = `INPUT…search-input`。
* **内文长度只作读数不断言**：基线 `/`=145、`/category`=1011、`/search`=57、`/library`=66、
  `/sources`=556、`/settings`=46；`/settings` 当时还是 Placeholders 占位，
  并行子代理正在实现 Settings 页，长度必然变 → 写死数值就是假 FAIL。

### G2 播放器快捷键 `g2_keys`
* Space：`video.paused` true→false→true。
* ArrowRight：`currentTime` 0→10±1s；ArrowLeft：位移 −10±1s。
  （基线 +10.3s / −9.6s 含 ~0.3s 播放漂移；本门先 `currentTime=0` 且确认暂停，读数更干净。）
* M：`video.muted` false→true，且 `mute-btn` 的 `aria-pressed="true"`。
* F：`fs-btn` 的 `aria-pressed` false→true→false。
* 输入框聚焦时 Space **不改变** paused；正对照（blur 回 `body`）能翻。
* 首页舞台是演示态（无宿主代理）没有媒体 → 本门把 `qa/media/gate-test.mp4`（30s）挂到
  `[data-testid=player-video]` 上再断言；拿不到媒体 → **SKIP**（环境问题）。
  该文件由 vite 以项目根为静态根直接提供（`/qa/media/gate-test.mp4`）。

### G3 控制栏淡出/回显 `g3_fade`
* 闲置 3s 后 `.player-controls` `data-idle="true"` 且 `opacity=0`。
* 派发一次真实 `mousemove` → 回到 `opacity≥0.99` 的耗时 **≤500ms**，跑两轮。

### G4 详情抽屉 `g4_drawer`
* 1280×800 开抽屉：`[data-testid=player]` 宽度差 **≥358px**（360−2；基线 1080→720，`--drawer-w:360px`），
  挤压而非遮罩。
* 切 375×812：抽屉高 **≈0.6×innerHeight ±2px**（基线 487.2 = 0.6×812）、宽 =375。

### G5 搜索 `g5_search`
* 范围三档单源/多源/综合 → `localStorage['flow.searchScope']` 分别为
  `mode=single|peerIds≥1`、`mode=multi|peerIds≥1`（勾第二个源后 =2）、`mode=all|peerIds=[]`；
  `[data-testid=scope-label]` 同步显示「单源 / 多源 / 综合」。
* 历史：预置 22 条（首尾同词「顶置词」）→ 界面 `[data-testid=hist-list]` 只有 **20** 条、
  首条仍是「顶置词」（去重置顶），localStorage 也被读写回 20 条。
* 综合首栏合并卡：搜「示例剧集」→ `[data-testid=grid-all]` 里存在 badge 文案 **「2 个来源」**。

### G6 切源无残留 + 分页 `g6_source_switch`
* 在 demo-a 分栏点 `[data-testid=peer-demo-b]`，于 **1/16/49/74/108/203ms**
  采样 `[data-item-id^="demo-a-"]` 计数，**必须全 0**（采样用 Python 侧绝对时刻停表）。
* demo-b 打开 `cat-series` 完整网格：**10 → 20 条**后 `[data-testid=load-more]` 消失、
  出现 `[data-testid=list-end]`「已经到底了」。
  （数据事实：demo-b 缺 `num%6==0` 的 4 条 → 24−4=20，第二页取满后 `nextCursor=null`。）

### G7 收藏 / 片库 / 源停用 `g7_favorites`
* 详情抽屉点 `[data-testid=fav-toggle]` → `flow.favorites == ["ppp://demo-peer-local/item-1"]`、
  按钮 `aria-pressed="true"`。
* `/library` 收藏栏 `[data-testid=fav-grid]` 恰 **1** 格 → 点 `[data-testid=fav-remove-0]` 后
  格子消失、出 `fav-empty`、`flow.favorites == []`。
* `/sources` 停用 demo-a（`.src-row[data-peer="demo-a"] [role=switch]`）→ 行 `data-enabled="0"`；
  之后 `/search` 范围弹层只剩 `scope-peer-demo-b`，`/category` 分栏只剩 `peer-demo-b`
  且 `page-category[data-peer="demo-b"]`。

### G8 375 横向溢出 `g8_overflow`
* 六路由在 375×812 下：`innerWidth == 375`，且
  `documentElement.scrollWidth` 与 `body.scrollWidth` **都 ≤375**（基线是 ==375）。
  用 `≤` 而不是 `==` 是为了不被经典滚动条占掉的十几像素误伤——溢出的真信号是「变宽」。

### G9 静态红线 `g9_static`
* 扫描 `src/**`（`.ts/.tsx/.js/.jsx/.css/.json/.html/.mjs`）+ 根 `index.html`：
  hex 字面量 `#[0-9a-fA-F]{3,8}` **除 `src/theme.css` 外 0 命中**；
  大小写敏感的 `hghub|minireel` **0 命中**。
* `docs/` 不在扫描范围：它是「UI 借鉴边界」文档，本来就用来说明参考对象
  （Minireel/HGhub），与 docs 自述的验收口径一致。

---

## 3. 已知环境限制（**别把阈值改回去**）

1. **headless rAF 节流 ⇒ G3 回显阈值 500ms。**
   `--headless=new` 下 requestAnimationFrame 被节流到 ~10fps，frame gap 中位 95–133ms；
   一次 60ms（`--fade-in-ms`）的 opacity 过渡在这种帧率下天然要 2~3 帧才走完。
   上一任实测回显 **266ms / 229ms**，所以判据定为 **≤500ms**；写 100ms 会稳定假 FAIL。
2. **`document.fullscreenElement` 在 headless 不可靠 ⇒ G2 只断言 `aria-pressed`。**
   headless 进入全屏后仍可能读到 `null`（Player.tsx 里已注明，并给了 800ms 宽限），
   所以 G2 只看 `[data-testid=fs-btn]` 的 `aria-pressed` false→true→false（组件内部全屏态）。
3. **演示态没有媒体**：浏览器预览下 `proxy_info` 拿不到 → 首页舞台是占位画面，
   `video.paused` 恒真、seek 无效。G2 因此自备 `qa/media/gate-test.mp4`（30s）。
4. **绝对内文长度 / 绝对像素不作判据**：内文长度随 Settings 实现而变（G1），
   抽屉宽度只断言「差值 ≥358」（G4）。
5. **并行改动风险（选择器来自源码，未能对着 live DOM 复核）** —— 本单禁止起服务器，
   所以下列选择器是从源码读出来的，标 `TODO(selector)`，并行子代理若改名需同步脚本：

   | TODO(selector) | 用在 | 依赖文件 |
   |---|---|---|
   | `scope-toggle` / `scope-single|multi|all` / `scope-peer-<id>` / `scope-label` | G5 | `src/pages/Search.tsx`（并行改动中） |
   | `grid-all` / `card-badge` / `hist-list` / `hist-chip` / `count-all` | G5 | `src/pages/Search.tsx`（并行改动中） |
   | `.src-row[data-peer] [role=switch]` / `src-list` | G7 | `src/pages/Sources.tsx`（并行改动中） |
   | `page-settings`（G1 有 `h1.page-title` 含「设置」兜底） | G1 | `src/pages/Settings.tsx`（并行改动中） |
   | `.player-controls` 的 `data-idle` / `getComputedStyle().opacity` | G3 | `src/styles.css`（并行改动中） |
   | `.drawer` 60vh / `--drawer-w` 挤压 | G4 | `src/styles.css`（并行改动中） |
   | `stage` / `home-empty` / `import-source` / `more-info` / `detail-drawer` / `fav-toggle` / `player-video` / `controls` / `fs-btn` / `mute-btn` / `.search-input` / `peer-<id>` / `cat-more-<catId>` / `load-more` / `grid-count` | G2~G8 | 未在并行改动范围，来自源码 `data-testid` |

---

## 4. 目录

```
qa/
  cdp.py                CDP 小客户端（共用；navigate/eval/key/click_selector/set_viewport/storage_reset…）
  run-all.sh            起服务 → 跑九门 → 汇总 → 按 PID 清理并断言
  gates/g1_route.py … g9_static.py
  media/gate-test.mp4   G2 用的 30s 本地测试片（vite 以项目根为静态根提供）
  .chrome/              run-all 起的 Chrome 的 user-data-dir
  .logs/                vite.log / chrome.log
```

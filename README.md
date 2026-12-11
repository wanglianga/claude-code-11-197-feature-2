# 车站导向牌批次校样台（BATCH-197）

印制班三块导向牌的批次校样与签认应用，使用 **React 19 + TypeScript + Vite 6** 实现；并提供 B 版离线交接：可下载入口单区、服务柜台单区与三区合册三份断网可单独打开的 HTML 校样。

| 牌号 | 版次 | 区域 | 站码 | 中阿对照文案 | 字形子集 | 首次到货记录 |
| --- | --- | --- | --- | --- | --- | --- |
| P01 | **A 版** | 0 · 车站入口 | B12 | 出口 B12 · المخرج | `fonts/A-0.woff2`（成对符号 36px@40） | `delivery/A-0.json` → `active:true` |
| P02 | **B 版** | 1 · 换乘通道 | C04 | 换乘 C04 · التحويل | `fonts/B-1.woff2`（成对符号 60px@40） | `delivery/B-1.json` → `active:true` |
| P03 | **B 版** | 2 · 服务柜台 | D09 | 服务 D09 · الخدمة | `fonts/B-2.woff2`（成对符号 60px@40） | `delivery/B-2.json` → `active:false`，复查 `delivery/B-2-retry.json` → `active:true` |

B 版符号沿用原 PUA 编号（`U+E100/E105`、`U+E300/E305`、`U+E500/E505`），但字形轮廓与字宽与 A 版不同（A 每字前进 450/1000 em、成对 36px；B 每字 750/1000 em、成对 60px，均为 40 CSS px 字号）。

题目附件 `/task-input/fixture.zip` 中的到货记录、`widths-A/B.json` 字宽表与三个本区字形子集已纳入本工程 `public/`，构建时原样发布到 `dist/`。

## 修订点（相对题给旧台）

旧实现 `fixture-src/src/main.tsx` 的问题与本修订的对应处理：

1. **跨区域/跨版次混料**：旧代码对每块牌都同时加载 `X-full` 与**另一版** `Y-full` 字体，P01 也要等 B 版全量字体，慢料拖住整批。
   → 每块牌只加载**本区字形子集** `fonts/<版次>-<区域>.woff2`，三条核验流水线完全独立、并发执行；P03 缺料不影响 P01/P02 签认。
2. **未到齐也能签认**：旧“签认”按钮始终可点，P03 首次记录 `active=false` 时仍可签。
   → 签认按钮仅在 `phase==='ready'` 时启用；ready 的硬条件是：本区到货记录 `active===true` **且** 本区 Board 字体加载完成 **且** Canvas 实测成对符号宽度与版次契约一致（A=36/B=60，容差 1.5px）、`document.fonts.check` 通过。禁用按钮的程序化点击也有 onClick 硬闸门兜底。
3. **记录不可查、易丢**：旧版只把 `"P01/A/0"` 复合串写入单个 `shipment` 键。
   → 结构化记录写入 `batch-proof-records-v1`（牌号、版次、区域序号与名称、站码、文案、字形文件、生效记录路径、签认时间、等待 ms、字形请求数、实收字节），并同步维护旧 `shipment` 复合键；页面“签认记录”表与 `window.__BATCH_RECORDS__()` 均可查询；关页重开、浏览器重启后仍恢复三条记录与整批完成态，并按记录中的 `confirmedRecordPath` 重新实绘正确字形。
4. **字宽变化导致站码横向位移**：旧 CSS 的 `--mark-space` 从未赋值，字体替换后符号槽宽度随回退字形变化，推动文案。
   → 符号槽用 CSS 网格首列固定宽度，宽度由随题 `widths-*.json` 字宽表在 40px 字号下插值得到（首帧即 36/60px，并有契约常量兜底）；`scrollbar-gutter: stable` 消除滚动条槽位变化。实测三块牌站码最大横向位移均为 **0 CSS px**（上限 4px）。
5. **传输预算无管控**：旧流程加载两个 full 字体。
   → 只请求三个本区子集，导航至三块签齐字形响应体实收 **55,396 字节（54.10 KiB）**，远低于 **115 KiB** 预算；页面遥测面板与核验报告同时记录请求数与字节。

## B 版离线交接（三份可单独打开的离线校样）

到站台核对的人员只能带走“能单独打开的一份 HTML”。因此新增离线交接面板，可下载三件互不依赖的离线校样，每件资源（字体、样式、脚本）全部内嵌，断网直接双击打开：

| 用途 | 文件名 | 区域 | 站码 | 字形子集 |
| --- | --- | --- | --- | --- |
| 入口值班员单区 | `offline-B-entry-area0.html` | 0 · 车站入口（正文仅此一处） | B12 | B-0 |
| 服务柜台单区 | `offline-B-counter-area2.html` | 2 · 服务柜台（正文仅此一处） | D09 | B-2 |
| 巡查员三区合册 | `offline-B-all-regions.html` | 0/1/2 依次可查 | B12 / C04 / D09 | B-0, B-1, B-2 |

**针对“旧件把另一版字形也塞进去、压小后同号新符号显示成旧字形”的根治**：

- 旧件同时内嵌 A/B 两版整套字形，子集化时按码位可能取到 A 版轮廓。本实现**只内嵌每个区域的最小 B 版字形子集** `public/offline/glyphs/B-{0,1,2}.woff2`（每个仅 696–720 字节、只含该区两个码位），由 `scripts/build-offline-fonts.py` 从 **B 版分区字形** `public/fonts/B-{0,1,2}.woff2` 精确抽取，脚本用记录笔逐条比较轮廓指令与前进宽度，断言子集轮廓与 B 版源**完全一致**、与 A 版同号**不同**（来源证明见 `reports/offline-font-provenance.json`）。
- 生成前，浏览器把待内嵌字体真正加载进 `FontFace` 并以 canvas 量宽，只有实测成对宽 ≈ **60px**（B 版契约；若为 36px 即说明取到 A 版旧字形）才产出。
- 因此同号（如入口区 `U+E100/E105`）画出的必为 B 版轮廓；核验脚本另以**逐像素截图**再次确认 B 版子集 ≠ A 版同号字形。

三件均为 B 版字形实绘；中阿文案 `dir="rtl"`、站码 `dir="ltr"` + `unicode-bidi:isolate`，方向正确；符号槽按 `widths-B.json` 在 40px 下插值预留 60px，站码不随字形移动。

### 离线交接实测结论（2026-12-11，本容器内执行 `npm run verify:offline`）

**52/52 断言全部通过，进程退出码 0**。用**全新持久化 profile** 在线下载三件并记录磁盘实收字节，随后**彻底关闭该浏览器**，改用**全新 profile、`offline: true` 断网**的 Chromium 以 `file://` 逐件打开：

| 用途 | 实收字节 | KiB | 出现区域 | 实测字宽 | 站码 | 断网外部请求 | 上限 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 入口单区 | **6,279** | 6.13 | 0（车站入口） | 60 px | B12 | 0 | ≤ 75 KiB |
| 服务柜台单区 | **6,271** | 6.12 | 2（服务柜台） | 60 px | D09 | 0 | ≤ 75 KiB |
| 三区合册 | **10,340** | 10.10 | 0/1/2（入口、换乘、柜台） | 60/60/60 px | B12/C04/D09 | 0 | ≤ 75 KiB |

- 三件均 ≤ 75 KiB 上限，且面板回写字节与磁盘实收一致。
- 断网打开：0 外部请求、0 页面错误，就绪自检 `data-offline-ready` 通过，每个区域 `document.fonts.check` 为真、实测成对宽均为 60px。
- 单区件正文只含该区一处（section 数 = 1），未出现其它区域站码；合册依次含 0/1/2 三区、可依次查完。
- 方向：全部区域中阿文案 `direction=rtl`、站码 `direction=ltr`。
- 防旧字形：三件中每个 B 版子集与 A 版同号字形逐像素**均不同**（5/5 断言通过）；另用字体工具确认轮廓签名与 B 版源一致、与 A 版不同。

报告：[`reports/OFFLINE-HANDOFF.md`](reports/OFFLINE-HANDOFF.md)、[`reports/offline-handoff-report.json`](reports/offline-handoff-report.json)、字形来源 [`reports/offline-font-provenance.json`](reports/offline-font-provenance.json)，离线打开截图 `reports/offline-{single-0,single-2,combined}.png`。

## 技术栈与目录

- React 19.1、TypeScript 5.9（strict）、Vite 6.3、`@vitejs/plugin-react` 4.4
- 验证：Playwright 1.55 + Chromium 140（Headless Shell / 完整 Chromium 均可）
- 复现服务器：Python 3 标准库 `serve.py`（托管 `dist/`，对 `/fonts/B-*` 施加额外 300ms 延时）

```
.
├── index.html                  # 入口 HTML
├── package.json / package-lock.json
├── tsconfig.json / vite.config.ts
├── Dockerfile / docker-compose.yml / .dockerignore
├── serve.py                    # 题给条件静态服务器（B 字形 +300ms）
├── public/
│   ├── delivery/               # A-0 / B-1 / B-2(active:false) / B-2-retry(active:true)
│   ├── widths-A.json widths-B.json
│   ├── fonts/A-0.woff2 B-0.woff2 B-1.woff2 B-2.woff2
│   └── offline/glyphs/         # B-0/B-1/B-2 最小字形子集（仅两个码位，供离线件内嵌）
├── reference/fonts/            # A-0/A-1/A-2 仅核验脚本逐像素对照用，不参与构建/部署
├── src/
│   ├── main.tsx / App.tsx / styles.css
│   ├── domain.ts               # 批次定义、版次/区域/牌号契约、记录类型
│   ├── hooks/useBatchProof.ts  # 单牌核验状态机与签认/复查/重置、离线交接预检与导出
│   ├── components/             # ProofCard / RecordTable / TelemetryPanel / OfflineHandoffPanel
│   └── lib/                    # urls / delivery / widths / fontLoader / glyphVerify / records / telemetry
├── scripts/verify.mjs          # Playwright 端到端核验 harness（题设节流 + 规定顺序）
└── reports/                    # 验证产物：VERIFICATION.md、verification-report.json、截图
```

## 本地启动命令

环境已预装 Node 22.14（`/opt/node-22/bin/node`）与 Python 3.12（`/opt/python-3.12/bin/python3`）；npm 与 pip 已配置国内镜像。

```bash
# 1) 安装依赖（含 Playwright 包；浏览器二进制见“验证方式”）
npm install

# 2) 类型检查 + 生产构建（静态发布版输出到 dist/，相对基址可任意子路径托管）
npm run build

# 3a) 按随题条件复现：启动带 B 版字形 300ms 延时的静态服务器
python3 serve.py --port 8765          # 或 npm run serve:fixture
# 打开 http://127.0.0.1:8765/

# 3b) 或用 Vite 预览构建产物（无 300ms 服务端延时）
npm run preview                       # http://127.0.0.1:4173/

# 4) 开发模式（热更新）
npm run dev                           # http://127.0.0.1:5173/
```

离线交接所需的最小 B 版字形子集 `public/offline/glyphs/B-{0,1,2}.woff2` 已随仓库提供；如需从 B 版源字形重新生成并校验轮廓一致，执行：

```bash
python3 scripts/build-offline-fonts.py    # 或 npm run build:offline-fonts（需 fonttools + brotli）
```

也可以直接把 `dist/` 交给任意静态服务器/CDN 托管（`base: './'`，资源均为相对路径）。

### 一键 Docker / Compose

```bash
docker compose up --build
# 然后打开 http://127.0.0.1:8765/
```

镜像为多阶段构建：`node:22-alpine` 内 `npm ci && npm run build`（构建阶段设置 `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`，应用镜像不需要浏览器），运行时 `python:3.12-slim` 仅托管 `dist/` 并运行 `serve.py`（监听 `0.0.0.0:8765`，保留 B 字形 +300ms 延时与健康检查）。本交付容器内无 Docker 守护进程，因此**未在本机实际构建镜像**；等价的运行/验证路径（`npm run build` + `serve.py` + Chromium harness）已实际执行，见下。

## 测试账号

本项目是**纯前端校样台，没有注册、登录、角色或后端鉴权**，因此不存在测试账号/密码，核验与手工操作均无需凭据。签认记录只保存在当前浏览器的 `localStorage`（键 `batch-proof-records-v1` 与兼容键 `shipment`）；点击页头“重置本批”可清空记录并重新核验。离线交接面板的三份 HTML 由浏览器直接下载到本机“下载”目录，不需要任何账号或联网即可打开。

## 验证方式

### 自动化端到端核验（已实际执行）

```bash
npm install
npm run build
npx playwright install chromium     # 首次运行需要；国内可加
                                     # PLAYWRIGHT_DOWNLOAD_HOST=https://cdn.npmmirror.com/binaries/playwright
npm run verify                       # 自动在随机端口启动 serve.py 并执行完整场景
```

`scripts/verify.mjs` 严格按题设条件驱动 **Chromium 140**：

- 视口 **720×640**、全新持久化 profile（空缓存）+ `Network.clearBrowserCache`；
- CDP `Emulation.setCPUThrottlingRate({ rate: 4 })`（**4 倍 CPU 降速**）；
- CDP `Network.emulateNetworkConditions`：下载 **300 KiB/s**（307200 B/s）、往返 **100 ms**；
- 由 `serve.py` 对 `/fonts/B-*` 施加**额外 300ms** 延时；
- P03 首次记录 `B-2.json` 为 `active=false`，复查点击后取 `B-2-retry.json`。

场景顺序与题面完全一致：

1. 导航后等待 P01、P02 正确版次字形实绘（canvas 实测 36/60px）→ 分别点击“签认 P01/P02”；
2. 确认 P03 处于 `incomplete`、签认按钮禁用，程序化点击禁用按钮不产生记录；核对前两条结构化记录的版次/区域/牌号与 `#complete` 的“待签（2/3）”；
3. 点击“复查到货”，等待 P03 经 `B-2-retry.json` 与 `B-2.woff2` 实际成形（实测 60px、码位 `U+E500/U+E505`）；
4. 以 50ms 间隔的页面内几何采样计算每块站码 `[data-station-code]` 从等待首帧到正确出画全过程的最大横向位移，并核对符号槽宽度始终为 36/60px；
5. 签认 P03 → 断言“整批已签齐（3/3）”与 3 条记录；通过 Playwright 网络事件统计导航至签齐的字形请求数与响应体字节；
6. 关闭页面、同一 profile 新开页面，再彻底关闭浏览器并用同一 profile 重启，两次都核对三条记录与完成态。

也可对已运行的服务器复用：`VERIFY_BASE_URL=http://127.0.0.1:8765 npm run verify`（此时 harness 不再自启服务器，但仍会施加全部浏览器节流条件）。若 `python3` 不在 PATH，可用 `PYTHON_BIN=/opt/python-3.12/bin/python3 npm run verify`。

### 最近一次实测结论（2026-12-11，本容器内执行 `npm run verify`）

**40/40 断言全部通过，进程退出码 0**（完整明细见 [`reports/VERIFICATION.md`](reports/VERIFICATION.md) 与机器可读的 [`reports/verification-report.json`](reports/verification-report.json)，截图在 `reports/*.png` 与 `reports/glyph-zoom/`）：

| 牌号 | 导航→正确出画等待 | 字形请求数 | 实收字形字节 | canvas 实测成对宽 | 站码最大横向位移 |
| --- | --- | --- | --- | --- | --- |
| P01（A/入口/B12） | 1929 ms | 1（`A-0.woff2`） | 18,152 B | 36.0 px（期望 36） | **0 px** |
| P02（B/换乘/C04） | 2196 ms | 1（`B-1.woff2`） | 18,580 B | 60.0 px（期望 60） | **0 px** |
| P03（B/服务柜台/D09，复查后） | 4704 ms（导航起算） | 1（`B-2.woff2`） | 18,664 B | 60.0 px（期望 60） | **0 px** |

- 字形响应体合计 **55,396 字节 = 54.10 KiB ≤ 115 KiB（117,760 B）**；字形请求共 3 次，均为 200、各 1 次，无 full 字体、无重复。
- 等待/缺货态：P01/P02 加载阶段与 P03 `active=false` 期间签认按钮均 `disabled`；对禁用的 P03 按钮执行点击后记录数仍为 2；P01/P02 已签状态不受影响。
- 三块可用时实际字形：卡片计算样式均应用 `Board-A-0 / Board-B-1 / Board-B-2`，`document.fonts.check` 通过，canvas 量宽与版次契约精确一致；高倍裁剪见 `reports/glyph-zoom/P0{1,2,3}-glyph@4x.png`。
- 持久化：关页重开（`reports/06-reopen-page-records.png`）与浏览器同 profile 重启（`reports/07-browser-restart-records.png`）后均查到 `P01/A/0`、`P02/B/1`、`P03/B/2` 三条记录，整批完成态恢复，记录中原始签认时间与等待/字节指标保留。
- 会话期间无未捕获页面错误、无控制台错误。

> 说明：等待毫秒随机器负载与调度略有波动（上一次复跑为 2004/2274/4637 ms），所有验收断言均基于阈值与确定性的几何/字节/记录条件，不依赖固定耗时。

### 手工核对路径

1. `npm run build && python3 serve.py --port 8765`，浏览器以 720×640 打开 `http://127.0.0.1:8765/`（DevTools 可设 CPU 4×、网络 300KiB/s + 100ms RTT；服务器已自带 B 字形 300ms 延时）。
2. 观察 P01/P02 先显示“正确 X 版符号已实际画出（成对宽 36.0/60.0px）”，签认二者；P03 显示“本区字形材料尚未到齐（active=false）”且签认按钮禁用。
3. 查看“签认记录”表已有 P01/P02 两条；点击 P03 的“复查到货”，待其状态变 ready 后签认 P03。
4. 页头变为“整批已签齐（3/3）”；刷新/关闭重开页面，三条记录仍在。
5. 在“B 版离线交接”面板（三区预检通过后）依次点击三个按钮，下载 `offline-B-entry-area0.html`、`offline-B-counter-area2.html`、`offline-B-all-regions.html`；断网后直接双击打开，核对三件各自可独立显示、全为 B 版符号、站码方向正确。

### 离线交接核验（已实际执行）

```bash
npm install
npm run build
npx playwright install chromium
npm run verify:offline      # 在线全新 profile 实下载三件 + 断网全新 profile 逐件打开
```

`scripts/verify-offline.mjs` 的流程与断言（52 项，详见 [`reports/OFFLINE-HANDOFF.md`](reports/OFFLINE-HANDOFF.md)）：

- 在线：全新持久化 profile 打开校样台，等“B 版三区预检”ready（三区实测 60px），用真实下载事件取得三件，记录**磁盘实收字节**并核对面板回写一致；
- 离线：**彻底关闭该浏览器**，另起**全新 profile、`offline:true`** 的 Chromium，以 `file://` 逐件打开，断言 0 外部请求、0 页面错误、就绪自检通过；
- 逐件核对：区域序列（单区 = 1 处、合册 = 0/1/2）、未串入其它区域站码、实测成对宽 60px、字形码位与区域对应、中阿 RTL / 站码 LTR 方向、符号槽 60px、站码文本完整；
- 防旧字形：把每件内嵌的 B 版子集与 `reference/fonts` 中 A 版同号字形**逐像素截图比较**，断言二者不同（5/5）；字体轮廓签名比对另见 `reports/offline-font-provenance.json`；
- 上限：每件 disk bytes ≤ **75 KiB**。

最近一次结果：三件实收 **6,279 / 6,271 / 10,340 字节**，全部 ≤ 75 KiB，断网 0 外部请求，52/52 通过，退出码 0。

## 页面内可观测接口

- `window.__PROOF_TELEMETRY__()`：每牌阶段、等待 ms、字形 URL/请求数/`encodedBodySize` 字节、实测宽度、各时间点。
- `window.__BATCH_RECORDS__()`：从 localStorage 读取结构化签认记录数组。
- DOM 钩子：`article[data-proof="P0x"][data-state][data-signed]`、`[data-sign="P0x"]`、`[data-retry="P0x"]`、`[data-station-code]`、`[data-mark-slot]`、`#complete`、`#receipts`、`#record-table tr[data-record-id]`、`#telemetry-table`。
- 离线交接钩子：`[data-handoff-status]`、`[data-handoff-area]`（含 `data-measured-width`）、下载按钮 `[data-handoff="single-0|single-2|combined"][data-filename]`、产物字节 `[data-artifact-bytes]`。
- 离线件自带自检：打开后 `<html>` 上出现 `data-offline-ready="true"`，`data-offline-selfcheck` 为 JSON，列出各区域实测宽度、字体族与 `document.fonts.check` 结果。

## 故障排查

- **Playwright 启动失败/缺系统库**：执行 `npx playwright install chromium`，必要时 `npx playwright install-deps chromium`（需 root）。本容器内 Playwright 默认解析到的 Chromium Headless Shell 可直接运行；若要强制完整 Chromium，可设 `VERIFY_EXECUTABLE_PATH=/home/node/.cache/ms-playwright/chromium-1187/chrome-linux/chrome`（注：本容器中该完整构建的 crashpad 启动异常，故 harness 默认使用 Headless Shell，二者同为 Chromium 140，CDP 节流/截图/字体行为一致）。
- **`serve.py` 提示找不到 dist**：先执行 `npm run build`。
- **端口 8765 被占用**：`python3 serve.py --port <其他端口>`，或 `VERIFY_BASE_URL` 指向已有服务。
- **字体在本机显示为方块**：安装中文字体（本容器已有文泉驿正黑 `fonts-wqy-zenhei`）与覆盖阿拉伯文的字体（DejaVu）；站码与中阿文案使用系统字体栈，不依赖 Board 字体，到货前后始终完整可读。

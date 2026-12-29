# HELIX 抢烧情报站

Anubis Chain（chainId 6714）每日 HELIX 抢烧的**只读**复盘面板：按链上 `LEDGER` 的 burn 事件还原「谁在抢、抢了多少席、出了什么价、烧了多少 DAI」，并把同一个发送方（`tx.from`）聚合成一支「车队」，跟踪每天出勤的巨鲸。

> 只读公共 RPC · 零私钥 · 不连接钱包 · 不发起任何交易

## 部署到 GitHub Pages（免费长期运行）

仓库自带 GitHub Actions 工作流 `.github/workflows/pages.yml`：**每天 12:20（UTC+8）** 在 GitHub 的服务器上采集最新一天的数据、重新构建静态站点并部署到 GitHub Pages。不需要自己的电脑一直开机，也不需要服务器。

### 一次性部署步骤

1. 在 GitHub 新建一个 **Public** 仓库（例如 `helix-burn-radar`），不要勾选 README / .gitignore 初始化。
2. 在本目录执行（本目录已初始化为 `main` 分支的 git 仓库）：
   ```bash
   cd E:\deepseekfiles\helix-burn-radar
   git remote add origin https://github.com/<你的GitHub用户名>/helix-burn-radar.git
   git push -u origin main
   ```
3. 打开仓库 **Settings → Pages → Build and deployment → Source**，选择 **GitHub Actions**。
4. 打开 **Actions** 标签，找到 `Update data and deploy GitHub Pages`，可以点 **Run workflow** 手动跑第一次。
5. 完成后访问：`https://<你的GitHub用户名>.github.io/helix-burn-radar/`

如果 push 时提示登录/权限问题，按 GitHub 的提示用 HTTPS 登录或配置 SSH key。仓库默认分支需为 `main`。

### 每天的工作流

- `schedule` 是 `20 4 * * *`（UTC）= **12:20（UTC+8）**。GitHub Actions 的 `schedule` 是尽力而为，实测多次延迟数小时；需要立即更新时在 Actions 页面手动 **Run workflow**，或依赖下面的本机兜底任务。
- `node scripts/collect.js --days=3`：补齐最近 3 天里缺失的日期（读取 Anubis RPC 的 LEDGER burn 事件与交易回执）。
- `node scripts/export-static.js`：生成 `dist/` 静态站点（overview、每日数据、钱包库、地址索引）。
- 如果 `data/` 有变化，用 `GITHUB_TOKEN` 自动提交回 `main`（提交信息 `chore(data): daily burn update`）。
- 将 `dist/` 部署到 GitHub Pages。

工作流已声明 `contents: write`、`pages: write`、`id-token: write`。若组织策略限制了写入，请在 **Settings → Actions → General → Workflow permissions** 中允许 GitHub Actions 读写仓库。

### 本地每日兜底（Windows 任务计划程序）

GitHub 的 cron 多次延迟（12:20 的计划到 13:45 仍未出现 run），因此本机增加每日兜底：

- 任务 `HELIX-BurnRadar-Sync`：每天 **12:25（UTC+8）** 运行 `scripts/daily-sync.ps1`（StartWhenAvailable、可唤醒、允许电池供电、执行时限 15 分钟）。
- 流程：对齐 `origin/main` → `node scripts/collect.js --days=1` → 有数据变化则 `git commit` + `git push origin main`（push 事件立即触发 Actions 构建部署）→ 轮询线上 `overview.json` 确认 `latestDate` 已是当天。
- 若采集/推送失败，或轮询约 2 分钟后线上仍是旧日期：自动从 Windows 凭据管理器（GCM）读取 GitHub token，调用 `workflow_dispatch` 让云端重新采集并部署，再轮询约 4 分钟确认。
- 只丢弃/重建 `data/` 下的本地改动；发现非 `data/` 本地改动或未推送的非 data 提交时，会跳过本地 reset 并直接走云端兜底。
- 日志：`logs/daily-sync.log`（`*.log` 已被 gitignore）。
- 手动补跑：`powershell -NoProfile -ExecutionPolicy Bypass -File scripts\daily-sync.ps1`，或在任务计划程序里启动 `HELIX-BurnRadar-Sync`。
- GitHub 的 `20 4 * * *` 定时任务与 push/workflow_dispatch 全部保留，形成「云端定时 + 本机兜底」双通道。

### 静态版说明

- GitHub Pages 上是纯静态版本：没有 Node 后端，**“同步链上”按钮会自动隐藏**；数据由 GitHub Actions 每天同步，最晚在 12:20（UTC+8）之后加上 Actions 排队延迟更新，刷新页面即可。
- 发布产物约 12MB（`dist/` 不提交到 git，由工作流每次构建），不包含任何私钥或签名材料。
- 本地 `node server/index.js`（8791）仍保留为可选的 API 模式（带“同步链上”按钮）；两种模式共用同一份 `data/`。
- 本地预览静态版：
  ```bash
  node scripts/export-static.js
  node scripts/preview-static.js     # http://127.0.0.1:8792
  ```
- 如果长期使用 GitHub Actions，可以停用本地 Windows 任务 `HELIX-BurnRadar-Collect` 与 DSH 的 12:10 采集步骤，避免重复抓取（本地看板仍可用）。

> 本目录已经完成 `git init`（分支 `main`）并做了初始提交，还没有添加 remote。把 `<你的GitHub用户名>` 替换后即可推送。

## 快速开始

要求：Node.js >= 20（本机 Node 26）。**不需要 `npm install`**，没有第三方依赖。

```bash
cd E:\deepseekfiles\helix-burn-radar
node scripts/collect.js --days=14     # 采集最近 14 个已结束窗口（11:59 UTC+8）的日期
node server/index.js                  # 默认 http://127.0.0.1:8791
```

也可以双击 `start.cmd`：打开浏览器并启动服务。

- 桌面页面：<http://127.0.0.1:8791/>
- 生成静态站点：`npm run build` → `dist/`；本地预览：`npm run preview` → <http://127.0.0.1:8792/>
- 改端口：`set PORT=8792 && node server/index.js`
- 允许局域网访问（手机同 Wi-Fi）：`set HOST=0.0.0.0 && node server/index.js`（仅建议可信网络）

采集指定范围：

```bash
node scripts/collect.js 2026-12-12 2026-12-25
node scripts/collect.js 2026-12-25 --force   # 强制重算某天
```

页面右上角「同步链上」会调用 `POST /api/refresh` 重新抓取当前选中日期（约 6–8 秒）。

## 每日自动采集

- 看板服务运行期间：启动时补齐最近 7 天缺失数据；之后每 5 分钟检查一次「最近一个已结束窗口（12:05 UTC+8）」的数据，`data/days/` 里没有就自动采集并写入。
- 每天 12:10（UTC+8）的 DSH 定时任务也会兜底执行 `node scripts/collect.js --days=1`；若服务已采集则会跳过。
- Windows 任务计划程序：任务 `HELIX-BurnRadar-Collect` 每天 12:15 直接运行 `node scripts/collect.js --days=1`（已设置 StartWhenAvailable、允许电池供电时运行、可唤醒）。即使 DSH 或看板服务没开，也会把最新一天的数据写入 `data/days/`。
- 每成功采集一天，`server/collector.js` 会把这一天增量合并进 `data/wallet-history.json`（全网钱包库）。
- 采集完成后刷新页面即可看到新一天的数据；也可点右上角「同步链上」手动触发。

### 重建全网钱包库（全历史）

```bash
node scripts/build-wallet-history.js --concurrency=4
```

从 LEDGER 的部署区块（14,922,059）扫描到最新块（约 1,526 个 5000-block 区间，实测约 7 分钟），并按交易回执聚合 `tx.from`、价格与成本，输出 `data/wallet-history.json`（约 4.4MB）。全历史扫描确认：最早 burn 在 2026-10-11（E2D7），E5 起基本每天 400 席（每个完整 epoch 2,800 席）；E1、E3 没有 burn，E2/E4 只有零星几席，所以页面显示覆盖周期为 E2、E4–E13。

若该文件不存在，`/api/wallets` 会回退为只统计已采集的日文件（最近 14 天）。日常不需要重扫全历史；新的一天会自动 merge。

## 页面内容

- **顶部 KPI**：本场中签席位（应为 400）、车队数、成交总耗、单席均耗、出价分布（最低 / P25 / 中位 / P75 / 最高，席位加权）、失败/重试燃气、首块占比、巨鲸集中度。
- **当日中签车队明细**：按席位 / 出价 / 总耗 / 笔数排序；每行给出车队地址、席位、笔数、席位加权均出价、单号实耗 Gas、单号 gasLimit、单号实耗 DAI、当日总耗；点「明细」看每笔燃烧交易。
- **巨鲸出勤热力图**：近 14 天累计席位 Top 12，单元格 = 当天席位（颜色越深席位越多），一眼看出每天谁在抢、谁常驻。
- **近 14 天趋势**：席位加权出价（P25 / 中位 / P75）折线图；每日成交与失败/重试燃气（堆叠柱）。
- **明日研判与趋势**：下一窗口倒计时（UTC+8 11:59，自动标 E13D6 这样的周期）；近 7 天加权中位价 / 单席成本 / 车队与巨鲸集中度摘要；用近 7 天加权中位价线性外推的下一窗口参考价；保守 / 均衡 / 激进 / 极限四档参考出价（近 7 天 P25 / 中位 / P75 / P90 均值）与历史覆盖天数、估算单席成本；近 14 天价格区间（P25–P75）加地板与模型外推的图表，以及近 7 天明细。**仅统计参考，不是预测**。
- **全网钱包库**：**全部历史周期**燃烧过的所有钱包（当前 7,972 个唯一地址，覆盖 2026-10-11 ~ 2026-12-25，E2、E4–E13，24,407 次燃烧 / 13,373 笔燃烧交易，其中重复燃烧 4,964 个）；可按地址或标签搜索，按重复燃烧 / 本 epoch 已烧 / 未烧等筛选，支持排序与翻页；可切换到「车队车头」查看 6,340 个 tx.from 的累计席位、总耗、加权均价、单日最大席位和本 epoch 出勤。点击地址弹出地址档案：全部周期汇总 + 最近 14 天逐日明细。
- **地址查询**：输入任意 `0x` 地址，查看它作为「车头（tx.from）」每天出勤的席位/花费，以及作为「燃烧钱包」被烧的记录。
- 已知地址标签在 `data/labels.json` 中人工维护（我方可编辑）。

## 数据口径

| 指标 | 定义 |
|---|---|
| 席位 | 当日 `LEDGER` burn 事件数；每个成功燃烧的钱包 1 席 = 500 LGNS。正常为 400 席 |
| 车队 | 燃烧交易发送方 `tx.from`（车头）聚合；**同一团队使用多个车头地址时会被拆成多支** |
| 均出价 | 按席位加权平均 `effectiveGasPrice`（gwei） |
| 单号实耗 Gas | 该车队所有燃烧交易的 `gasUsed` 总和 ÷ 席位数 |
| 单号 gasLimit | 该车队所有燃烧交易的 `gasLimit` 总和 ÷ 席位数（均值） |
| 单号实耗 DAI | 该车队总燃气成本 ÷ 席位数；成本 = Σ `gasUsed × effectiveGasPrice` |
| 出价 P25/中位/P75/P90 | 按席位加权的分位（每个钱包权重 1）；最低/最高为单笔成交价 |
| 首块占比 | 第一个有 burn 的块中成交席位数 ÷ 当日总席位 |
| 失败/重试燃气 | 首个燃烧块 −1 到最后一个燃烧块 +1 的窗口区块内，发往 LEDGER 或当日燃烧入口合约、且未产生 burn 事件的交易燃气费（含回滚）；仅作废油估算 |
| 巨鲸等级 | 当日席位 ≥50 巨鲸 / ≥20 大型车队 / ≥8 批量车队 / ≥2 小队 / 1 散户 |
| epoch | 以 2026-12-21 为 E13D1，每 7 天一个 epoch 递推（12-21～12-27 为 E13）；钱包库中的「本 epoch 已烧 / 未烧」按运行日所在 epoch 与已采集数据判断，截至最新数据日期 |
| 明日参考价 | 近 7 天席位加权中位价线性外推（限制在近 7 天中位价区间上下外扩约 10%–15%）；四档 = 近 7 天 P25 / 中位 / P75 / P90 均值；估算单席成本 = 参考价 × 近 7 天平均单席 gas ÷ 1e9 |

燃烧扫描窗口：每日 11:55–12:05（UTC+8），若该窗口无事件则回退全天扫描。

## 数据来源

- Anubis RPC（默认 `https://rpc2.anubispace.org`，自动故障切换到 `rpc.anubispace.org` / `zjgame.web3origin.com/bondrpc`）
- `LEDGER`：`0x9e68f61e2615cc1d2c4a2d0026bfc1ebfdf68c1b`
- 事件 topic：`0x16b309670cfc6e855d1def7ee55e395827e8a8694f4c701ffe0adbc7b75121cc`
- 每笔燃烧交易的 `tx` + `receipt`（`gasUsed`、`effectiveGasPrice`、`gasLimit`）
- 不读取任何第三方接口或私钥；标签为人工维护

## 目录结构

```
helix-burn-radar/
├─ .github/workflows/pages.yml   每天采集数据 + 构建 + 部署 GitHub Pages
├─ server/
│  ├─ rpc.js            多节点 RPC、批量请求、超时
│  ├─ collector.js      按日采集 burn 事件 → 车队/价格/gas/失败燃气
│  ├─ wallet-history.js 全历史钱包索引的读取与增量合并
│  └─ index.js          本地 HTTP 服务与 API
├─ scripts/
│  ├─ collect.js              采集指定日期
│  ├─ build-wallet-history.js 全历史钱包库扫描（约 7 分钟）
│  ├─ export-static.js        生成 dist/ 静态站点
│  ├─ preview-static.js       本地预览 dist/
│  ├─ daily-sync.ps1          本地每日采集 + 提交 + 推送 + 云端兜底
│  └─ pages-ops.js            workflow_dispatch 与线上日期检查
├─ data/
│  ├─ labels.json
│  ├─ wallet-history.json     全历史钱包/车头索引（约 4.4MB）
│  └─ days/                   每日 YYYY-MM-DD.json
├─ public/              前端（纯 HTML/CSS/JS，无构建步骤）
├─ dist/                静态构建输出（gitignored）
└─ start.cmd
```

## API（只读）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/overview` | 所有已采集日期摘要、近 14 天巨鲸累计、标签 |
| GET | `/api/day/:date` | 某日完整战报（车队、逐笔交易、区块、燃烧钱包） |
| GET | `/api/address/:address` | 地址作为车头 / 燃烧钱包的历史 |
| GET | `/api/wallets` | 全网钱包库：`type=wallets|operators`、`q`、`filter`、`sort`、`dir`、`page`、`pageSize` |
| POST | `/api/refresh` | 重新采集指定日期；body `{"date":"YYYY-MM-DD"}`，缺省为最近已结束窗口 |
| GET | `/api/health` | 服务状态 |

## 已知差异 / 注意

- 第三方面板常把「多车头」合并成一支车队（例如上表 #3「2 笔 / 2 车头」）；本页按链上 `tx.from` 独立统计，**同一个团队用多个发送地址会被拆成多支**，这是为了可复核、不猜测地址归属。
- 「失败/重试燃气」是窗口块内非中签交易的估算，包含部分非燃烧相关的回滚交易；仅用于观察废油量级，不是精确会计科目。
- 数据为链上原始值计算，可能与第三方面板的口径/汇总不同。
- 「明日研判」的模型只是用过去 7 天的线性趋势与历史分位做的透明统计参考，回测覆盖天数以「出价不低于当日地板 / P25」定义，没有考虑抢块顺序、名额瞬间售罄、机器人临时加价等情况，**不保证明日成交**。
- 本工具不构成投资建议。

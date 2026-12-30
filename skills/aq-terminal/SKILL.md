---
name: aq-terminal
description: "查看 A量化 已公开发布的数据：今日竞价/尾盘选股结果、大盘温度、入选股与AI持仓的个股分析（评级、止损止盈、主力行为）、AI自动盘成绩单和因子迭代记录。适合手机或任何不能直连A股行情源的环境，用户问“今天选了什么”“这只票怎么看”“AI盘表现如何”时使用。"
---

# A量化 · 公开数据查看

## 候选执行检查　selection-rc.1

原榜先核 run、质量状态、策略模式、基线名单与正式数量。同批冲突暂停引用。影子记录只在离线 screen.html 本地查看，不向网页或中继上传。参见[影子执行契约](../ashare-swing-screen/references/shadow-review.md)。选股只在实际执行后引用回执。独立列出已用技能、接口、来源、截止、规则版本、证券池、覆盖和逐项通过、失败、未知。观察、人工、正式、失效、真实成交分开。证据不足或没有合格标的时答“暂无合适标的”。

本技能只读已公开的 JSON，手机也可用。公开包可能由本机或云端生成，是发布时的快照，不是实时行情。不能依据预定任务、网页加载时间或中继连通性推断今天已经选股或行情仍在更新。

## 数据地址

按[跨端核验](references/evidence-bridge.md)核时间、批次和准入。固定同一提交或选一个能访问的来源，切换后重新核验：

- `https://raw.githubusercontent.com/Suqi854/-A/data/data/`
- `https://suqi854.github.io/-A/data/`（开启 GitHub Pages 后可用；同一站点根目录 `https://suqi854.github.io/-A/` 是交易终端风的只读网页，可以直接把这个链接发给用户在手机上打开）

| 文件 | 内容 |
|---|---|
| `manifest.json` | 最近一次发布时间 `updated`、全量或增量发布模式 `full`，以及当时的交易阶段 `phase` |
| `latest.json` | 行情总览：`indices` 指数、`overseas` 外围、`breadth` 市场温度（涨跌家数/涨跌停/成交额/主力净额/中位涨幅）、`regime` 大盘多空、`top` 涨幅榜、`inflow` 主力净流入榜、`last_run` 最近一次选股、`accounts.ai` AI自动盘摘要 |
| `picks/latest.json` | 最近一次选股：`items` 为入选股票（每项有 `score` 评分、`prob` 参考值及 `prob_src`、`prob_label` 口径、`price` 选出价、`stop`、`target1`、`target2`、`strategies`、`reasons`、`risks`，标签成熟且已回填时可能有 `ret_1d`、`ret_3d`、`ret_5d` 和 `outcome`）；`cand_list` 只展示部分候选；本批准入看 `research.selection` |
| `picks/YYYY-MM-DD.json` | 某一天的全部选股记录 |
| `runs.json` | 最近最多 60 次选股，逐批核对日期、场次及状态 |
| `strategy-status.json` | 当前场次政策和反馈摘要，不能覆盖过去批次的原始决策 |
| `analysis/index.json` | 有公开分析的股票列表，覆盖以实际索引和各自时间为准 |
| `analysis/<代码>.json` | 个股完整分析，代码写成 `sh600519` 或 `sz000858`。主要字段：`rating` 评级、`advice` 建议、`score`、`plan` 交易计划（`buy_zone`、`stop`、`target1`、`target2`、`rr`、`rules`、`supports`、`resistances`）、`main_force` 主力行为（`label`、`desc`、`evidence`）、`factors`、`signals`、`reasons`、`risks`、`lessons` 学习要点、`kline` 日K |
| `ai.json` | AI自动盘：`positions`、`trades`、`stats`（胜率、盈亏比、最大回撤）、`equity_curve` |
| `learn.json` | 自我迭代：当前因子权重 `weights`、历史版本 `history`（每次变化的原因）、策略胜率、概率模型的检验结果 `model.metrics`、选股成绩单 `picks` |

## 读取方法

1. 先读 manifest，再按问题取所需的公开文件。CLI 可在已有引擎目录用 `python -m aq5.cli public picks --json`，其余参数为 latest、runs、manifest、index、ai、learn 或 analysis 600519。文字摘要可能误读空榜或概率；JSON 取不到就直接读原文件。不要为只读查询启动服务或执行 pick。
2. 查今天选股先核北京时间与实际场次；需要全天时分列竞价和尾盘，不用最后一批代替。分别核对发布、批次、个股行情与分析的时间。跨日、来源不明、模型/模拟或资料陈旧先说明；盘中超过 30 分钟未更新额外提示，未满 30 分钟也不称实时。
3. 可用 Python 时，以目标日期、场次和原批次单对象做离线结构校验：`python scripts/audit_run.py --date YYYY-MM-DD --session close < run.json`（在本技能目录执行，场次也可为 auction 或 manual）。仅输入该公开批次，不输入私有包。脚本不联网、不验证报价源或模拟环境、不评价收益；先核跨文件一致性和 mock。无脚本时按上述核验表逐项核查。校验失败仅影响相关结论，不据此重跑选股。

## 回答规范

- **今天选了什么**：先报实际日期、场次、扫描/精评数、研究原榜与正式数量。status=done 不等于政策通过；只观察、报价受阻、准入未通过、尚无数据、确实空榜分别解释。保留原 reason。核实正式结果后才列证券、选出价、评分、原计划及关键风险；未经核验的候选不能递补。没有原价格就不补估。
- **这只股票怎么看**：先报个股实际行情与分析时间，再给原评级、计划、条件、反证和风险。所谓主力行为是模型假设，列证据和替代解释，不推断机构身份。用户是在学习量化交易，要用白话解释指标的含义（比如 RSI 超买、均线多头排列、ATR 止损、盈亏比）。
- **AI 盘表现**：先核 performance.valuation_status 和 daily_pnl_status，再按有效口径给出模拟收益、样本、胜率、盈亏比、最大回撤和公开 AI 盘持仓，无法估值不记零。另外可以引用 `learn.json` 的选股成绩单：次日 / 3日 / 5日胜率，以及达到止盈和触发止损的次数。
- **系统在怎么学习**：核日期后解释最近一次有记录的变动，说明哪个因子的 IC 上升或下降、权重怎么调整了，区分 `model.metrics.usable`、当前生效版本、当批 `prob_src` 和实际标签。经验分不转成概率，可展示不等于已启用。
- 如果股票不在 `analysis/index.json` 里，只说本次公开索引未覆盖，不推断退市、未入选或无持仓。如果当前环境有命令行且能访问行情源，可以改用 `aq-engine` 技能现场分析。
- 始终说明这些是模型输出、模拟数据，仅供学习，不构成投资建议。不要编造 JSON 里没有的价格或结论，也不要把概率说成确定会涨。

## 隐私

公开 AI 盘不等于本人账户。公开目录可能带有加密私有包；普通查询不下载、不解密、不索取密码或 token，不拿空自选字段推断本人持仓。仅使用和展示必要的公开字段。

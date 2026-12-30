# 影子筛选执行契约　selection-rc.1

这一入口只写用户明确指定的本地评估库，不访问账户、网络、模型权重和调度器。不要把原对话、资产、个人身份、令牌、账户或网址凭证写入输入。只记录必要的公开市场事实和无身份的审核结论。使用 Python 3.10 以上版本，指定非系统盘的工作目录与临时目录，开启 UTF-8。命令入口见本技能首页。没有可靠的执行环境时只交付证据清单并说明未运行。

## 执行顺序

1. 明确要查历史榜单、调用原服务固定筛、研究 A/B/C 还是复盘。核对实际可用工具及参数。列出确实读取的技能、实际调用名、数据源、请求/收件时间、截止、范围分母、覆盖分子、未完成与阻断原因。skills_used 是调用方声明，skills_verified=false 不能单独证明调用。外部工具结果保留独立回执及版本。
2. 冻结交易日历和当时证券池，默认沪深主板。逐只补同源原始日线、当期行业与核心股、可成交容量、风险证据和催化。不得将新收到的资料回填旧批次。旧 swing-daily-v1 用原服务查询，离线 legacy_formula 仅是公式对照。AQ5 strict-a-v1 读原批次，正式榜与旧筛选均独立。只读请求不得执行旧选股任务。
3. 本地运行 screen-input-v1。新名单必须有 --ledger 生成的 result_id 和时点一致的 status。无台账的试算只用于诊断。核对 input_hash、scope_hash、calendar_hash、规则、来源、session、coverage、每项 PASS/FAIL/UNKNOWN、降级和硬排除。计算覆盖不等于完整证据覆盖。切勿只报幸存者。人工优先只能在 MANUAL_REVIEW 内说明，给出独立原因、反证、风险和出处。不得加入系统排序。
4. 先报告可用结论，再列各路线及版本、参考、触发、失效、有效日、风险、备选和缺口。只能引用范围内已核验部分。如果 status.active 为空、状态未知或审计模式，明确“暂无合适标的”。不凭名称、题材或目标数量补位。触及价位不推定成交。展示失效后新判断须引用旧记录、终止原因、新证据和新编号。
5. 若引用原服务存在明细冲突、工具缺失、重复代码、跨市场日历冲突或源不同，分开呈现并暂停合并。解释巨量时同时列供给压力和后续承接两种可能，给出能否重新收复、相对强度及下一次量价验证。不得断言资金身份。

## 最小输入及单位

UTF-8 JSON。代码须含小写交易所前缀。时间须带时区，日期为 YYYY-MM-DD。所有价格为元，金额为人民币元，股数按股，收益率为小数，stake_pct 用百分数值。所有带出处的证据对象必填 source、version、published_at、received_at。公开时间不晚于收到，收到不晚于 as_of。聚合证据用较晚的完成时间，逐条原始时点另存。UNKNOWN 省略字段或用 null，不用假零。核对交易所公告原文、公告时间、更正版和散列属于上游审阅工作，程序检验引用关系，无法证明填报事实真实。

- 根对象 schema=screen-input-v1，as_of，session，calendar，scope，skills_used，stocks。calendar 是证据对象，含有序唯一 sessions，覆盖至少65个已完成交易日和后续评价日期。scope 是证据对象，含 symbols，可显式指定 boards 数组 MAIN、GEM、STAR、BSE。未授权的非主板不参与。日线截止采取原工具保守时钟，15时30分03秒后才可用。次日9时15分以后仅接受 audit_only=true 的回查。后续日历不足的窗口不可补猜。
- stocks 每项必填 symbol、origin、series。origin 取 system、manual、observe、excluded。观察和剔除不进榜。manual 补同名证据对象，另含 symbol、reason、counterevidence、risk，来源应独立核实。股票池有代码而无输入记 PENDING。重复或池外代码拒绝整批。
- series 直接用已核对的日线回执。字段为 symbol、interval=1d、source=tencent 或 sina、adjustment=none、started_at 或 completion_cutoff、fetched_at、cache.used=false、bars。逐条含 date、open、high、low、close、volume_shares、complete=true、calendar_completion=true，可附 source_timestamp、action。公开脚本输出 calendar_basis=downstream，依旧要求外部核历。不混源，不拼接复权，不将原始成交手数当股。遇停牌、缺口、除权除息、陈旧或不足时等下一批完整证据。
- context 是收盘后形成的证据对象，含 symbol、session，布尔 tradable、non_st、clean_actions_65、no_material_risk，数值 cap_cny、float_cny、capacity_cny、required_cny 及 capacity_basis。以可参与金额对照目标金额，来源写明成交深度、冲击和限制假设。market_phase 取 advance/range/decline，theme_phase 取 early/rotation/stable/climax/fading。阶段由有证据的上游研判给出，缺失留空。market、industry、leader 各为独立收盘证据对象，含 id、from、to、return5、basis。六个交易日首尾同窗，禁止自比，细分行业应剔除自身，经营核心另核。不得把粗行业当核心。
- A 还需 catalyst_confirmed=true 及 catalyst_reference，后者含 symbol、event、未来 event_at、verified=true、page、sha256 和交易所或巨潮 HTTPS 文件证据对象。缺失保留形态研究。B 不依赖该催化。
- C 的 business 是独立证据对象，含 symbol、documents 和 bindings。documents 每项为原文证据对象，含相同 symbol、verified=true、page、sha256，version 唯一。bindings 将 scope、ownership、sales_profit、orders、catalyst、valuation、no_warning 各自对应到原文 version。仅接受巨潮、沪深交易所公开域。研究字段为 issuer、chain、segment、period、consolidation、counterevidence、relationship（direct/controlled/minority）、stake_pct、segment_sales、total_sales、attributable_segment_profit、net_profit、currency=CNY、customer、binding、order_cny、event、event_at、event_active、diluted_shares、conservative_profit_cny、benchmark_pe、scenario_basis、material_warning。净利润按归母同口径，参股不得把对方收入直接并表。统一盈利期间和估值假设，框架协议、基金出资、产品送样不能替代客户订单。亏损、无法拆分和估值不可比时不晋级。条件未成熟仍单列。
- screen-result-v1 中每只仅有一条记录，lanes 分开，unique 去重，禁止相加。排序以5日行业超额降序，同分 A 才参考总市值不超过50亿元，最后以代码稳定排序。plans 仅供诊断，只有系统 CANDIDATE 且在有效期、无新增风险时才能查开盘条件。次日开盘必须严格高于参考且低于对称目标。触及失效或出现新反证即冻结终止，未触发开盘即到期，不延展。

## 台账和复盘

- operation 省略即 screen。命令后附 --ledger 和一个独立新库路径。status 传 result_id、at。invalidate 另传 symbol、reason。续评在对应股票传 supersedes 及 new_evidence，时间和收件都须符合新评估。不要修改旧行。台账仅有本地防误改措施，真实性依赖原始留存与外部只读备份。禁止把本地库同步到网页。
- review 传 result_id、symbol、route、sessions、rows、source、adjustment、session_proof、calendar_hash、observed_at。sessions 是冻结的 evaluation_sessions 有序前缀。每行含 symbol、source、adjustment、date、complete、action、open、high、low、close、volume，缺日用 null。执行模拟还需真实记录的 trade_verified、suspended、locked_open、locked_close、new_veto、limit_up、limit_down。costs 含 source、buy_bps、sell_bps、slip_bps、minimum_cny、shares。简化模型按买卖单边综合费率和单笔下限，不能表达的税费阶梯留空。开盘买入，同日只观察，最早下一交易日可卖。paper 是固定期限退出的条件情景，触线顺序单列，不假设按止损价成交。受限板、队列不明、公司行为或费用缺失不计算可执行净值。fill_review 仅处理用户已经核实并脱敏的闭合回执，receipt 内含 ledger=REAL、status=COMMITTED、receipt、closed、paid_cny、sold_cny、fees_cny。没有经纪系统接入。
- transition 传 version、after、at、evidence。候选依次进入 VALIDATING、FORWARD、REVIEW。可转 DISABLED、ROLLED_BACK。状态只是人工审查记录，不代表已过验证。发布、晋级和实盘没有入口。新参数另起版本、另冻结日历和前瞻批次，禁止改写旧结果。

---
name: ashare-trade-review
description: 录入并复盘A股真实或模拟成交、持仓做T和动态调仓，复用本人确认账本、去重分账，以冻结持有基线比较成本后结果；保留失败与未闭环，新经验仅未来生效。
---

# 成交录入与复盘

## 候选执行检查　selection-rc.1

若包含筛选复盘，先核[影子执行契约](../ashare-swing-screen/references/shadow-review.md)和冻结编号。触发、影子模拟和真实闭合回执单列。先记失效，禁止把破位改成洗盘，不能把换周期当延续。核对当期费率、滑点、T+1、停牌、限价及先后不明，资料缺失标 UNKNOWN。不得把影子记录写入实盘账。

AQ5 复盘按[跨端核验](../aq-terminal/references/evidence-bridge.md)定位当日当场的原记录。AI 自动盘、个人模拟与真实成交分别对账；持仓估值异常或缺少前收时保留原状态，不把缺收益写成零，不拿当日新模型重填旧胜率。

先给本次最重要结论：继续、暂停或验证哪项动作，事实依据、恢复/失效条件及备选。盈利与过程有效性分别评价，违规盈利不证明规则有效。

新增输入先草稿→本人确认，既有确认直接复用，不反复确认。真实、纸面账户与报价情景分账；quote、触发和提醒不生成成交。实际量价费时来自用户确认记录，未知费用不填零；录入实际数量不等于建议下单数量。真实违规、部分成交和未闭环如实保留。

录入与归因按[复盘记录](references/review-contract.md)，全机会分母、实际净胜率、跨日冻结基线、事前协议规定的定期复盘统一按[验证流程](../ashare-strategy-validation/references/validation-protocol.md)。T失败后另作永久调仓也保留原失败、费用和剩余敞口，不重命名洗掉成绩。

同步按[账本契约](../ashare-analysis/references/ledger-and-sync.md)与[私人账户合同](../ashare-analysis/references/private-account-contract.md)核真实回执；CONFIRMED_PENDING_LOCAL仍待处理，本地COMMITTED与同版本读回一致才称本地记账完成，云副本与手机读回另核。本公开包只保留通用复盘流程；真实或模拟个体记录、凭据、原始行情、私有运行源码与策略参数不得打包。技能规则不自动创建定时任务、发送通知或连接券商交易，无实际设施就输出待落地模板与缺口。
# 独立核算对账与迟到凭证规则

## 1. 同源回避与跨期查件
- 核算主体（`accountantActorId`）与动作执行人（`executorActorId`）、稿件作者（`authorActorIds`）严禁同源或存在关联利益冲突。
- 同人换任期回来核查历史动作时，必须按当前时刻重新校验有效绑定与回避关系。

## 2. 外部凭证去重与原账只增不改
- 去重键：`(enterpriseId, receiptSource, externalReceiptId)`。
  - **相同键重复送达**：幂等返回既有分录，记为「已去重跳过」。
  - **同一原分录 + 不同外部凭证**：新增独立 `adjustment` 分录逐笔留痕。
- 原分录（`entryKind = 'original'`）严禁修改金额或删除。

## 3. 停派后结算边界
- 停派状态下默认禁止新增业务支出；
- 仅当急停记录显式设定 `allowPostStopSettlement = true` 且目标动作发生在停派前时，允许出具核销与迟到补记意见。

## 4. 未知收入铁律
- 仅当存在可核验外部实收到账凭证时，`revenueStatus` 才可置为 `confirmed`；
- 仅凭线索预约、口头成交或估算口径时，必须保持 `unknown`，严禁补 0 冒充已确认零收入。

# 独立审查回避、一票否决与撤证溯源规范

## 1. 同源回避红线
- 审查主体（`reviewerActorId`）不得出现在稿件作者（`authorActorIds`）、主责绑定或执行人集合中，且不得与其存在关联主体冲突。
- 发现利益冲突时立即拒绝出具审查意见并上报控制中心改派。

## 2. 一票否决只增不改
- 任一有效否决（`preservesVeto = true` / `vetoActive = true`）持久保留；
- **更换审查人或重新发起审查请求绝不得自动清除既有否决**；
- 单次独审意见请求锁（按 `budgetReservationId`）失效/改派/未知时不得重发或代批。

## 3. 跨项目撤证溯源（直接 + 间接）
- **直接引用**：活动 `citedEvidenceIds` 或 L4 记忆 `linkedEvidenceIds` 命中被撤证 ID；
- **间接引用**：定位正文（`positioningJson`）、历史审批理由（`review_verdicts.rationale`）引用被撤证编号；
- **不误伤原则**：无直接也无间接依赖的独立草稿必须保持可用。

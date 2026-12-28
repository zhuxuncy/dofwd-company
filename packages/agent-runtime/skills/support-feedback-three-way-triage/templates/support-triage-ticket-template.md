# S08 脱敏反馈三分流诊断单

- **脱敏客户标签**：{{customerLabel}}
- **关联项目 / 授权**：{{projectCode}} / {{mandateId}}
- **关联成果编号（如有）**：{{productSaveId / 无}}
- **隐私脱敏核验**：已移除姓名、手机、邮箱、Token 与私有链接

## 1. 原始问题脱敏摘要
- **反馈现象**：{{desensitizedFeedback}}
- **复现步骤与环境**：{{stepsOrNA}}
- **已核查事实**：{{产品侧是否存在保存记录 / 复现结果 / 功能边界}}

## 2. 唯一分流结论
- **分流分支**：`{{telemetry_missing / product_defect / feature_request}}`
- **分流依据**：{{...}}
- **当前状态与路由目标**：
  - 漏报 → 留痕核查统计链路（`dispatchedToRepair = false`）
  - 缺陷 → 插件启用 & T01 在任：派 T01；否则保持 `awaiting_intake`
  - 需求 → 转 A01 `product` 主责（`dispatchedToRepair = false`）

## 3. 禁用提醒
- {{明确写出本次禁止的错误动作，如禁诱重交 / 禁代修 / 禁误派需求}}

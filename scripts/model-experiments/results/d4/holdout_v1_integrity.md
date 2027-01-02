# D4.1 holdout-v1 完整性 / 隔离检查

- 实际样本：151（唯一 151），group：85（声明 85）
- split：test；manifest 缺失：0；声明计数：{"total":151,"explicitRoot":0,"multiCandidate":0,"multiSessionAmbiguous":9,"unjudgeable":11,"pendingLabelAudit":151}
- 标签状态：pending_audit（151/151 pending_audit）；结构分类：{"single_session":125,"multi_session":17,"multi_session_ambiguous":9}

## 隔离

- 整 group 留出：部分 group 数 0；非 test split 样本 0
- 与冻结评估重叠：id 0 / group 0
- 与审计批次 plan 重叠：id 0
- 与人工审计产物重叠：id 0 / group 0
- 仓库其他文件引用 holdout id：0

## 重复检查

- bundles.jsonl 缺失 0；server=true 0；duplicate=true 0
- holdout 内重复 example 组：28（涉及 84 条，跨 group 的重复 0）
- 与 train/val 相同 example 文本的样本：2（抽查为非整份重复，仅通用单行相同；详见 JSON）

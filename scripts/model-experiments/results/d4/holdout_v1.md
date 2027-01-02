# D4.4 独立留出集 holdout-v1

- 版本：holdout-v1（schema=d4-holdout-v1），冻结日期：2027-01-02
- 来源：manifest test split 的近重复 group 整组；manifest sha256=`591ed8bd5731c591ea6efe0d5c20a19ed4712a2dcd50a63fdb9e584b1e350a63`
- 选择：groupSize<=8，排除 D1-D3 冻结评估/审计批次/人工审计占用 group；目标 150 条
- 标签审核状态：pending_audit（尚未人工盲审；不参与训练、规则调参、回归 fixture）
- 总样本：151；group 数：85

## 样本结构分类（冻结时自动检测）

- 明确根因样本（已完成人工标签）：0（待审）
- 多候选样本（已完成人工标签）：0（待审）
- 多 session 歧义样本：9（保留，不删除）
- 无法判断样本（无法读取或参考类别为其他/未知）：11（保留，标记 unjudgeable_reference / bundle_not_readable）
- 待根因盲审样本：151

## 后续批次持续留出

- 每批审计样本按 manifest group 整组预留约 10%（`reserveHoldoutFromBatch`），已进入 holdout 的 group 不再进入训练/调参队列。
- 审计标签补齐后按 explicit_root / multi_candidate / multi_session_ambiguous / unjudgeable 四类统计报告。

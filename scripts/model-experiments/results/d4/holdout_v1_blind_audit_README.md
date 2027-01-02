# holdout-v1 独立人工盲审说明

- 样本来源：`scripts/model-experiments/data/holdout_v1.json`（version=holdout-v1，sha256=`95d158404e7f7080f878c5c5160f2ee1b76fe33f6e26d0b18b4dabdce0c9707b`）
- 审计文件：`scripts/model-experiments/results/d4/holdout_v1_blind_audit.jsonl`（151 行 JSONL，每行一个样本）
- 日志位置：`/home/HDD/logshare/logshare-logs-20261212/<id>`（按 id 只读对应 bundle；审计员自行查看日志原文）

## 盲审规则

- 本审计文件不包含模型预测、规则候选、参考类别、manifest example 或 session 结构标记，避免提前影响判断。
- 审计员只根据日志原文填写 `label`，不得参考系统预测；不得自动用模型/规则结果回填。
- 允许标签：`confirmed_root_cause`、`multiple_candidates`、`multi_session`、`unclear`、`insufficient_evidence`。
- `evidenceLines` 填日志原文行号/可定位片段；`notes` 记录判断理由；`reviewer` / `reviewedAt` 记录审核信息。
- 未审核样本保持 `auditStatus="pending_manual_audit"`、`label=""`，不得视为已确认正确。

## 允许标签含义

- `confirmed_root_cause`：能够从原文确认唯一根因。
- `multiple_candidates`：存在多个无法互相归因的候选根因。
- `multi_session`：多进程/多会话样本，根因归属依赖会话判断。
- `unclear`：日志不足以让审核者判断。
- `insufficient_evidence`：关键日志缺失/不可读/关键证据不足。

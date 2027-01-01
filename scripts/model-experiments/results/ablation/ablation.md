# 实验 B：输入级特征消融

- 样本：71（来自 /home/xiaowei/FCLdocs/scripts/model-experiments/results/audit/predictions_audit.jsonl 的 model 评估样本，种子 20270102）

| 遮罩 | n | 粗类 Top-1 | 相对 baseline | top1 标签改变率 |
| --- | --- | --- | --- | --- |
| baseline | 71 | 25.4% | +0.0pp | 0.0% |
| mod | 71 | 25.4% | +0.0pp | 2.8% |
| version | 71 | 25.4% | +0.0pp | 0.0% |
| stack | 71 | 28.2% | +2.8pp | 16.9% |
| mixin | 71 | 22.5% | -2.8pp | 12.7% |
| thread | 71 | 23.9% | -1.4pp | 14.1% |
| keeperr | 71 | 25.4% | +0.0pp | 5.6% |

## 各类别对遮罩的敏感度（Top-1 变化最大的类别×遮罩）


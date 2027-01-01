# 真实日志模型评估总报告（scripts/model-experiments）

- 生成时间：2027-01-02
- 评估对象：生产模型 `static/models/log-cls`（architecture=evidence-chain-v1，dim=16384，
  labels=154，version=v0.2，weights.bin sha256=171547e4f7ed51aa…7ae7，评估全程未修改）
- 数据：/home/xiaowei/logclassify（当前实测 74230 bundle 元数据 / 72211 条带参考标签记录，
  非历史口径数字）
- 代码立场：所有推理复用生产实现（localModel.js / matcher.js / searchPipeline.js），
  未另写分类逻辑；规则引擎输出只作对照，不当金标。

## 1. 数据集质量（data/manifest.json / manifest.md）

- 排除 3657：server_log 3639、flagged_duplicate 18（全部记录原因）。
- 泄漏防护：代表行模板哈希边 60195 条 + 历史全文聚类覆盖 1494 成员，
  并查集合成 8134 个连通分量；跨 split 泄漏自查（分量/模板/聚类）全部为 0。
- 划分：train 41672 / val 12668 / test 14214（按分量贪心配平 60/20/20，种子 20270102）。
- 重复与近重复：4767 个单样本分量、3367 个多样本分量（最大 9583），
  同模板/同聚类的样本全部整组进同一 split。
- 低频类别：下载失败(7)、着色器(36)、存档损坏(41) 等无法支撑独立评估，
  只计入整体，不单独分层（已在 manifest.lowFreqCategories 记录）。
- 数据组织缺陷（影响评估而非模型）：bundle 常混合多次运行的文件
  （如 DX341f：hs_err 属于上一次进程，latest.log 属于继续游玩的进程），
  单 bundle 按单日志评估会引入歧义（人工盲审中 2 例因此判 unclear）。
- 参考标签质量缺陷：full_index 的 21 类由关键词签名分配，人工复核 66 例中
  23 例（34.8%）与真实根因明显不符或缺失。粗类一致率因此系统性偏低，
  只能用于相对比较，不能当准确率解读。

## 2. 当前模型基准（results/baseline/eval.json / eval.md）

### 2.1 粗类别对齐（弱参考标签，n=248）

| 视图 | Top-1 | Top-3 | Macro-F1 | Weighted-F1 |
| --- | --- | --- | --- | --- |
| model-only（classifyLog） | 27.8% | 51.2% | 0.23 | 0.29 |
| pipeline（analyzeLog，规则+模型仲裁） | 35.1% | - | 0.30 | 0.35 |

### 2.2 人工细粒度盲审（66 例可判定）

| 判定 | 模型 top1 | pipeline top1 |
| --- | --- | --- |
| 细粒度正确 | 26（39.4%） | 51（77.3%） |
| 部分正确（top3 内/家族正确） | 13（19.7%） | 20 |
| 错误 | 27（40.9%） | 2（3.0%） |
| 无法判定/弃权 | 9 | 2 |

生产 pipeline 显著优于裸模型：规则层与结构化证据修正了大部分模型错误
（高置信错误样本中 pipeline 细粒度正确率 9/10）。

### 2.3 置信度校准（model-only 分数）

| 分数区间 | n | 一致率（粗类） |
| --- | --- | --- |
| 0.00–0.50 | 6 | 33.3% |
| 0.50–0.70 | 11 | 18.2% |
| 0.70–0.85 | 19 | 5.3% |
| 0.85–0.95 | 40 | 15.0% |
| 0.95–1.00 | 172 | 33.7% |

置信度完全失准：69% 样本落在 0.85–1.00，正确率仅 ~30%；高置信错误 148 条。
模型 softmax 在 max 聚合下饱和到 1.0，分数不能作为可靠性信号。
「0.85 阈值」在真实数据上没有可靠性含义。

### 2.4 未知检出与错误归因

- 参考「其他/未知」样本 14 例：pipeline 弃权 12、断言页面 2（弃权机制有效）。
- 模型 softmax 几乎总有 top-1（14 例中 12 例有输出且分数可达 1.0）——
  模型层没有弃权能力，是错误归因风险的主要来源。
- pipeline 已知类样本错误归因率 65.3%（粗类口径）/ 3.0%（人工细粒度口径）。

### 2.5 证据忠实度（Evidence Faithfulness）

- rootCause 行可回溯原文：246/265（5 条不可回溯全部是乱码字节 U+FFFD
  被引擎归一化为「（乱码）」造成的比对假阳性，非引擎缺陷）。
- 方案层引用的证据 0 条超出原文；模组归属 0 例无原文支持。
- 把普通警告当崩溃根因：pipeline 有 outcome/launchState 保护
  （launched 状态下 warningOnly 降级），人工盲审未发现此类误判。
- 结论：忠实度问题不在“无中生有”，而在“选错证据”——
  27 例细粒度错误的根因都不是编造的，而是把次生/背景错误当成了主因。

## 3. 模型薄弱点（按严重程度）

1. **细粒度训练数据缺失（最根本）**：154 标签没有可靠金标；训练样本 78/78 全对
   只是训练记忆。人工盲审 top1 细粒度正确率 39.4%，与训练成绩完全脱节。
2. **置信度饱和 + 无弃权能力**：分数分布 0.95–1.00 占 69%，其粗一致率仅 33.7%；
   高置信错误 148 条。分数不可用于任何可靠性决策。
3. **mod-dependency-missing 过度泛化**（top1 占比 14%，粗类 fp=21）：
   误报样本 TmneMq/SPnMFN/WRp2Nw/JZb4HJ/Jsa87k。
4. **glgeterror 成垃圾桶标签**（top1 13 次，多数与 GL 无关）。
5. **crashed 状态对 warning 级标签的 -0.5 硬惩罚误伤真实致命故障**：
   Vulkan 设备初始化失败全错（0/15），vulkan-backend-init-warning 被压到第二。
6. **重复次生错误淹没单次根因**：崩溃报告中重复几十次的 JSON/CNFE 行
   持续获得 max+hits 奖励（WRp2Nw、JZb4HJ、kRhj26、8wDcDa 等）。
7. **实验 B 证明输入特征不是瓶颈**：遮蔽模组/版本/栈帧/mixin 任一区域，
   粗类 Top-1 变化 ≤±3pp；去栈帧反而 +2.8pp。失败来自标签设计与聚合，不是特征缺失。

## 4. 动态实体提取分析

### 4.1 版本三元组（results/entity-check/entity_check.json，n=74）

| 字段 | 一致 | 一方缺失 | 都缺 | 不一致 |
| --- | --- | --- | --- | --- |
| Minecraft 版本 | 60 | 9 | 5 | 0 |
| Java 版本 | 0 | 24 | 18 | 32 |
| Loader | 24 | 48 | 2 | 0 |

- Java「不一致」绝大多数是**格式粒度差异**（extractScene 给全版本 17.0.2，
  version_map 归一到主版本 17），不是提取错误。
- **真实缺陷 1（D2 已修）**：hs_err 的 `# JRE version: OpenJDK Runtime Environment ...` 行
  会让 extractScene.javaVersion 抓到整句描述（样本 pqI7dN）；现只取括号内版本号，脱敏版本返回空。
- **真实缺陷 2（D2 已修）**：extractScene 的 loader 识别依赖 `Loading Minecraft X with Y` /
  `Fabric Loader Y` 字样，ModLauncher 风格的 Forge/NeoForge 日志漏检
  （48/74 一方缺失）；现按 `net.neoforged` / `net.minecraftforge` / `--fml.*` / `VersionInfo` 等强标记识别。
- 实体存在 ≠ 因果归属：人工盲审中未发现“模组名出现在日志即被归因”的案例
  （modId 归属 0 例无原文支持，pipeline 的 modId 都来自 TRANSFORMER 帧/
  Mod ID 行/handler 帧等结构化证据）。

### 4.2 特征表达与碰撞

- 字符 3-5 gram 无语义特征族：实验 B 显示模组名/版本信息对模型决策贡献 ≤2.8%。
- 归一化碰撞：normalizeText 仅小写+压缩空白，无数字/路径归一——
  线程名 ModLoadingWorker-1 曾被 nodeKind 误判（上一轮已修），
  模型层面不同日志的 `17.0.2`/`21.0.7` 等版本数字会产生共享 n-gram，
  但数字 n-gram 同时也是 exit-code/OOM 证据的载体，本次未观察到需要
  修改特征定义的碰撞案例（按约束未动 16384 维特征定义）。
- 分类错误 vs 特征不足的区分：27 例模型错误全部是「日志中存在正确证据
  但聚合选了错误标签」（分类/聚合错误），而非「正确证据未进入候选」——
  e3videnceNodes 覆盖率核查显示正确标签所需的证据行普遍已在候选中。

## 5. 下一轮实验方案（results/experiments_plan.md）

- 实验 A（基准）与 B（消融）已完成并记录；C（难负样本清单）已产出具体样本；
  D（训练策略）给出 D1–D5 顺序设计。
- 优先级：D1 补人工标注数据 > D3 聚合方式（不动权重可 A/B） >
  D4 severity 惩罚按标签配置 > D2 类别权重 > D5 难负样本。
- D2/D3 后续（含 train weak sample 深度 rg 扫描）：`hardneg-v4` 在冻结测试集上把模型粗类 Top-1 从 28.23% 提升到 33.06%
  （+12 纠正/0 新增粗类错分），Macro-F1 0.2259→0.2789；pipeline 与忠实度不变，Unknown 弃权 12→11；已按用户指示把 `hardneg-v4` 替换为生产模型，原生产模型副本与回滚信息见 `d3/configs.json`。
  详见 `D1_D2_D3_REPORT.md`、`d3/weak-sample-scan.md` 与 `scripts/model-experiments/d3/configs.json`。

## 6. 修改文件清单

新增（全部为评估工具与产物，不影响生产加载流程）：

```
scripts/model-experiments/lib/common.mjs
scripts/model-experiments/build-eval-dataset.mjs
scripts/model-experiments/evaluate-log-classifier.mjs
scripts/model-experiments/ablate-features.mjs
scripts/model-experiments/check-entities.mjs
scripts/model-experiments/pick-audit.mjs
scripts/model-experiments/show-case.mjs
scripts/model-experiments/summarize-audit.mjs
scripts/model-experiments/data/manifest.json + manifest.md
scripts/model-experiments/results/baseline/  (eval.json / eval.md / predictions.jsonl)
scripts/model-experiments/results/ablation/  (ablation.json / ablation.md)
scripts/model-experiments/results/audit/     (audit_template.jsonl / audit_summary.json / audit_summary.md / predictions_audit.jsonl)
scripts/model-experiments/results/entity-check/ (entity_check.json / entity_check.md)
scripts/model-experiments/results/experiments_plan.md
scripts/model-experiments/results/SUMMARY.md（本文件）
```

本轮后续 D2/D3 已做小范围生产代码修复（动态实体提取、crashed 下 Vulkan warning 惩罚、训练脚本外部难负样本参数），生产模型权重/meta 仍保持原样；完整清单与指标见 `D1_D2_D3_REPORT.md`。

## 7. 模型状态确认

- 生产模型权重（weights.bin）：**未修改**（sha256 与任务开始前一致）。
- 16384 维特征定义：**未修改**。
- 154 个标签映射：**未修改**。
- 模型架构：**未修改**。
- 独立实验模型：**未产生**（本次无训练；D1–D5 需先补标注数据）。

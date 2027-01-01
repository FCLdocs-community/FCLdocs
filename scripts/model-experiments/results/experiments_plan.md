# 模型优化实验设计与记录（scripts/model-experiments/）

本文件记录四个对照实验的设计、执行状态与结果。所有实验均不触碰生产模型文件
（`static/models/log-cls/weights.bin`、`meta.json`），实验产物只写入本目录。

公共口径（详见 SUMMARY.md）：

- 参考标签 = full_index 的 21 类粗类别（关键词签名规则，弱参考，非人工金标）。
- 细粒度结论 = 人工盲审 74 例（results/audit/audit_summary.json）。
- 模型输入 = 真实 bundle 原文（≤2MB），推理链路与生产一致（localModel.js parseModel + classifyLog）。

## 实验 A：当前模型基准（已完成）

- 数据：test split（group 隔离、泄漏自查 0）分层抽样 284，成功分类 265。
- 结果（粗类对齐）：model-only Top-1 27.8% / Top-3 51.2%；pipeline Top-1 35.1%。
- 人工细粒度（66 例可判定）：model top1 正确 39.4%、部分正确 19.7%、错误 40.9%；
  pipeline top1 正确 77.3%、错误仅 2 例。
- 与历史“top1 0.8840/0.8729”不可比：历史口径是与规则教师/人工集一致率，
  且评测集经过 12 轮修复迭代；本口径是隔离测试集上的独立评估。

## 实验 B：输入级特征消融（已完成）

方法：模型特征为整行字符 3-5 gram 哈希，无法在向量层拆分语义特征族，
因此在输入层遮蔽特定信息区后用生产 featurize/classifyLine 重新推理（71 例人工审查样本）。

| 遮罩 | 粗类 Top-1 | 相对 baseline | top1 标签改变率 |
| --- | --- | --- | --- |
| baseline | 25.4% | - | - |
| mod（去模组清单行） | 25.4% | 0.0pp | 2.8% |
| version（去版本行） | 25.4% | 0.0pp | 0.0% |
| stack（去栈帧+Caused by） | 28.2% | **+2.8pp** | 16.9% |
| mixin（去 mixin 行） | 22.5% | -2.9pp | 12.7% |
| thread（去线程前缀） | 23.9% | -1.5pp | 14.1% |
| keeperr（只留错误语义行） | 25.4% | 0.0pp | 5.6% |

结论：

1. 模型粗类 Top-1 对任何单一信息区的遮蔽都不敏感（±3pp 内）——
   失败模式不是“缺某类特征”，而是**任意区域都能用泛化 n-gram 撞出高分错误标签**。
2. 去掉栈帧反而 +2.8pp：栈帧带来的通用字符片段是噪声源之一（16.9% 预测被改变）。
3. 语义特征（模组名/版本/加载器）对模型决策几乎无贡献（改变率 ≤2.8%），
   它们目前只通过规则层（classifier.js 的 depSignal/exit/ holy 等注入）起作用。

## 实验 C：难负样本分析（分析完成，样本清单已产出）

人工盲审确认的高发混淆对（每对都有具体样本佐证，见 audit_summary.md）：

1. **mod-dependency-missing 过度泛化**：37/265 的 top1 是它，粗类矩阵 fp=21。
   - 误报样本：TmneMq（着色器崩溃）、SPnMFN（native libc JNI 符号缺失）、
     WRp2Nw/JZb4HJ/Jsa87k（JSON 解析/注册项缺失日志）。
   - 特征成因：`Mod 'X' requires ... which is missing`、`requires any version`、
     `Expected range/Actual version` 等模板被字符 n-gram 泛化到任何含模组名+缺失语义的日志。
2. **glgeterror 当垃圾桶**：top1 出现 13 次，其中大量与 GL 无关
   （FsFd9t/ATlYiC 认证、V4ZpTR /sys 权限、bGLe89 超时）。
   GL 文本片段（`GL_ERROR`、EGL/ANGLE 行）与其它标签的 n-gram 撞车。
3. **vulkan-backend-init-warning 在 crashed 日志中被系统性压制**：
   classifier.js 对 crashed 结果把 severity ≤ warning 的标签 score -0.5，
   而 Vulkan 设备初始化失败的日志确实会崩溃（VmWGdA/d1A7D4/treMQc 全错）。
   → Vulkan 类 0/15。
4. **重复次生错误淹没单次根因**：崩溃报告里重复几十次的 JsonSyntaxException /
   CNFE 行（WRp2Nw、JZb4HJ、Jsa87k、kRhj26、8wDcDa）让 max+hits 聚合持续奖励错误家族。
5. **hs-err-access-violation 与 sigsegv-sigabrt 的信号细分**：
   驱动崩溃（nvoglv64.dll/atio6axx.dll）细粒度应给驱动更新方案，
   模型只能到 hs-err 级；此对需要 Problematic frame 的结构化信息（规则层已具备）。

建议补充的难负样本族（下一轮训练用，全部可从 test split 独立样本中提取）：

- 含 `requires ... missing`/`MISSING` 字样但根因是着色器/原生库/JSON 的日志。
- 含 GL/EGL/Vulkan 文本但根因是认证/超时/权限的日志。
- 崩溃报告中重复出现 JsonSyntaxException/CNFE 但根因为其它异常的日志。
- Vulkan 设备初始化失败且进程退出的日志（vulkan-backend-init-warning 需要正例权重）。

## 实验 D：训练策略对照（D1-D3 已执行小规模子集）

前提（本次已验证）：细粒度训练数据不存在是当前最大瓶颈——154 标签没有可靠金标，
训练集 78/78 全对不代表真实分布。在补数据前调参没有意义。

执行记录（2027-01-02）：合并任务只执行了 D1 冻结测试评估、D2 明确缺陷修复，以及 D3 的小规模难负样本/轮次对照。
结果见 `D1_D2_D3_REPORT.md`；结合 train weak sample 深度 rg 扫描后的 `hardneg-v4` Top-1 为 33.06%（基线 28.23%），但随后按用户指示已将该候选替换为生产模型，原生产模型保留在 `d3/original-production/`。

计划顺序（每步一个因素，独立评估于同一 test split）：

1. **D1 数据优先**：用人工盲审流程标注 val/test 中高频混淆标签
   （mod-dependency-missing、glgeterror、vulkan、hs-err 细分），
   目标每标签 ≥50 例干净样本；训练样本与 test split 的分量隔离由 manifest 保证。
2. **D2 类别不均衡**：对 D1 数据按标签做 class-weight（权重 ∝ 1/sqrt(n_c)），
   对照不加权；指标看 Macro-F1 与低频标签 Recall，不看整体准确率。
3. **D3 聚合方式**：classifier.js 的 `max + 0.005*hits` 换成
   `mean(top-k 节点) + max*0.5`（抑制重复行刷分），这是推理层参数、不动权重，
   可直接 A/B。
4. **D4 severity 惩罚**：把 crashed 状态下 warning 标签 -0.5 的硬惩罚改为
   按标签配置（vulkan-backend-init-warning 等本就描述致命故障的标签豁免）。
5. **D5 难负样本**：加入实验 C 清单，对照 D2 最优配置训练。

每轮记录：原始/实验权重 SHA256、dim=16384、labels=154、manifest 版本（seed 20270102）、
训练参数、粗类与人工细粒度两套指标、低频标签退化情况。

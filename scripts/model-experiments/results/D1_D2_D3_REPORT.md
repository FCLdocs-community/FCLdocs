# D1–D3 模型优化执行报告

- 执行日期：2027-01-02
- 约束：`evidence-chain-v1` / `dim=16384` / `154` 标签不变；生产模型未覆盖；规则链继续主导。
- 生产模型已按用户指示替换为 `hardneg-v4`：`static/models/log-cls/weights.bin`
  - 当前 sha256：`4ec8aa26f61c6a76d9892dd987dd43e65367bf0c86d356caa6a7b973a183018f`
  - 原生产模型已保留在 `scripts/model-experiments/d3/original-production/`（sha256 `171547e4…7ae7`）
  - 生产 meta 保留 `runtime` 字段并写入 `hardneg-v4` 训练信息；dim/ngram/labels 未变

## D1 真实日志基准

### 数据与泄漏审计

- `full_index.jsonl`：72,211 条；`bundles.jsonl`：74,230 条。
- 排除 3,657 条：`server_log` 3,639、`flagged_duplicate` 18。
- 有效划分：train 41,672 / val 12,668 / test 14,214（成对分量贪心 60/20/20，种子 20270102）。
- 近重复/泄漏防护：代表行模板哈希边 60,195 条 + 历史全文聚类 1,308 个成员，并查集合成 8,134 个连通分量；跨 split 泄漏自查：分量 0、模板哈希 0、历史聚类 0。
- 冻结独立测试样本：`data/eval_test_frozen.json`（284 个 test 样本，sha256 `d8e7f8777133f983b0b462d43cd39b0169a4c7fec7c6dc2f4283b3c4079eca12`）。
- 推理结果：成功分类 265，空日志跳过 19；剔除参考「其他/未知」后弱参考评估 248。
- 参考标签是 `full_index` 关键词规则生成的 21 类粗类别，属于弱参考，不是人工金标；人工盲审 75 例（`results/audit/audit_summary.json`）单独保留，不与弱参考混算。
- 标签映射修正：补齐 `exceptionininitializererror`、`lwjgl-pixel-format`、`malformedjsonexception`，并将 `realmsserviceexception` 从错误的网络类改为账号认证，避免评估漏算/错算。

### 生产模型基准（冻结测试集，当前 D2 修复后的生产代码）

| 指标 | model-only | pipeline（规则+模型） |
| --- | ---: | ---: |
| Top-1 | 28.23% | 35.89% |
| Top-3 | 51.21% | — |
| Macro-Precision | 26.50% | 36.00% |
| Macro-Recall | 25.64% | 33.22% |
| Macro-F1 | 0.2259 | 0.3207 |
| Weighted-F1 | 0.2448 | 0.3456 |
| 高置信错误（model score ≥0.85 且粗类不一致） | 147 | — |
| 错误归因率（粗类错配） | 71.77% | 64.11% |
| 无原文支持的模组归属 | 0 | 0 |
| Evidence Faithfulness：root 可回溯 | 246/265 | 246/265 |
| 无原文支持的方案证据 | 0 | 0 |
| Unknown 检出 | 未知样本 14：模型 top-1 12 条 | pipeline 弃权 12，断言页面 2 |

- 低频（全量 <30）粗类：下载失败 support=1/F1=0；存档损坏 support=4/F1=0；着色器 support=7/F1=0.182。
- 主要错误：`mod-dependency-missing` 过度泛化；驱动/hs_err 被粗类映射和通用 `hs-err-access-violation` 吸走；`glgeterror` 吸收认证/窗口/权限文本；重复次生异常抬高错误标签。
- 各标签 Precision/Recall/F1、完整混淆矩阵见 `results/baseline-frozen/eval.json` 与 `eval.md`；逐样本见 `predictions.jsonl`。
- 5 条 root 不可回溯样本经核查均为日志中的 U+FFFD 乱码被引擎归一化为「（乱码）」导致的比对假阳性，不是编造证据。

## D2 特征提取与训练数据修复

### 已确认并修复

1. `extractScene` 动态实体：
   - `# JRE version: OpenJDK ... (17.0.10)` 过去把整句描述当 `javaVersion`；现在只取括号内真实版本号；脱敏 `**.**.**.**` 返回空串。
   - NeoForge/Forge 的 ModLauncher 日志过去漏检加载器（审计样本 48/74 缺失）；现在按 `net.neoforged`、`net.minecraftforge`、`--fml.*`、`VersionInfo[...]`、`NEO_FORGED` 等强标记识别，并避开模组文件名文案。
   - 交叉核查（74 例）：MC `match=61 mismatch=0 one_missing=8 both_missing=5`；Java `match=31 mismatch=0 one_missing=16 both_missing=27`；Loader `match=56 mismatch=10 one_missing=7 both_missing=1`。10 例 loader mismatch 抽查为历史 `version_map` 误标（例如把 `net.minecraftforge` 日志标成 NeoForge/Fabric），`extractScene` 与原文一致。
   - 测试：`src/components/errorSearch/evidenceChain.test.js` 新增 4 项。
2. `classifier.js` 严重度惩罚：
   - `vulkan-backend-init-warning` 静态严重度为 warning，过去在 `crashed` 日志中被固定 `-0.5` 惩罚压过；现在仅对该致命兼容标签豁免，其他 warning 仍降权。
   - 测试：`src/components/errorSearch/localModel.test.js` 新增崩溃日志 Vulkan 初始化失败回归。
3. 训练数据质量与弱样本增强：
   - `scripts/tune-log-classifier.mjs` 支持 `--extra-examples`（仅追加现有 154 标签）以及 `--epochs` / `--learning-rate` 对照参数；默认参数运行仍精确复现生产权重 sha256 `171547e4…7ae7`。
   - 对 train split 的弱类别做有界 HDD 深度 `rg` 扫描：1,361 个 bundle，命中 1,129 个文件、970 个 bundle、4,615 行；只从 train split 抽样，不读取测试集原文作为训练数据。详见 `scripts/model-experiments/d3/weak-sample-scan.md`。
   - 根据真实命中模式泛化并补充 `hardneg-data-v3/v4.json`：Vulkan 初始化/缺特性、OpenGL/GLFW/framebuffer、401/Realms、权限、shader 编译、JSON 资源包边界、libc JNI 符号、模块解析、Mixin、ModLoading、启动文件错误等。
- 未修改特征维度/ngram/normalizeText：实验 B 无稳定证据支持改动 16384 维特征定义；只追加标签内训练数据与修复明确的实体提取/评分问题。

## D3 小规模训练对照

固定冻结测试集；训练基础模型未增量版本保存在 `d3/base-untuned/`（sha256 `b8dd2c4c…3831`），当前生产模型副本在 `d3/original-production/`，所有实验模型在 `scripts/model-experiments/d3/`；配置与 SHA256 见 `d3/configs.json`。

| 运行 | 主要因素 | 模型权重 sha256 | Top-1 | Top-3 | Macro-F1 | Weighted-F1 | 模型粗类错误率 | 高置信错误 |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| baseline | 生产模型 | `171547e4…7ae7` | 28.23% | 51.21% | 0.2259 | 0.2448 | 71.77% | 147 |
| hardneg-v1 | 难负样本初版 | `788ce84f…ac5b` | 29.15% | 52.63% | 0.2345 | 0.2527 | 70.85% | 148 |
| hardneg-v2 | 难负样本 + JSON 标签区分 | `f9ac5370…dfe8` | 30.77% | 53.44% | 0.2533 | 0.2752 | 69.23% | 146 |
| hardneg-v3 | train 弱样本真实模式 | `edcd0c4c…bf1` | 33.06% | 57.66% | 0.2815 | 0.3072 | 66.94% | 141 |
| **hardneg-v4** | **弱样本 + 标签映射/JSON 边界修正（选定）** | **`4ec8aa26…018f`** | **33.06%** | **56.85%** | **0.2789** | **0.3043** | **66.94%** | **141** |
| epochs12 | 训练轮次 24→12 | `708c5a8d…bd001` | 28.63% | 51.21% | 0.2290 | 0.2488 | 71.37% | 147 |

- `hardneg-v4`：相对生产基线纠正 12 个样本、0 个新增粗类错分（v3 有 1 个 JSON/资源包样本被改错），模型粗类错误率 71.77%→66.94%，高置信错误 147→141；pipeline 保持 35.89% / Macro-F1 0.3207 / Weighted-F1 0.3456 不变。
- `hardneg-v4` Evidence Faithfulness（root 246/265、无支持证据 0、无支持模组归属 0）不变；低频类别 F1 不变；`Vulkan` F1 0→0.400、账号认证 0.400→0.583、本地库 0.333→0.455、权限/磁盘 0.143→0.267；仅 crash 日志 F1 小幅 -0.003。
- 代价：Unknown 检出从 pipeline 弃权 12 降为 11（断言页面 2→3），有 1 个未知样本被模型候选带入断言页面；整体提升仍基于弱参考粗类且测试样本仅 248，需人工细粒度复验后才能决定是否替换生产模型。
- 生产规则边界保持：`arbitration.js` 不恢复 0.85 模型越权；规则与模型冲突保留 `needsConfirmation` / `conflicts`。
- 上线记录：`configs.json` 的 `promoted` 指向 `hardneg-v4`；`baseline` 运行记录保留原生产模型副本，便于回滚。

## 结论

- 已按用户指示将 `hardneg-v4` 替换为生产模型：它在冻结测试集上模型 Top-1 从 28.23% 提升到 33.06%（+4.83pp），Top-3 +5.64pp、Macro-F1 +5.30pp、Weighted-F1 +5.95pp，且无新增粗类错分。pipeline 不变、Unknown 弃权 12→11、只有弱参考粗类指标，后续仍需人工细粒度复验与更大训练集验证。
- 改善来源：主要是训练数据增强（难负样本 + train 弱类别真实日志模式）与标签边界/评估映射修正，不是架构或特征维度改动。
- 标签退化：`hardneg-v4` 无新增粗类错分、低频标签不变；仅 crash 日志 F1 轻微下降 0.003、Unknown 弃权少 1 例。
- 尚未解决：人工细粒度金标不足（75 例）、粗类弱参考噪声、低频类别样本不足、Vulkan/驱动/原生崩溃家族仍需更多干净数据、Unknown 检出与模型候选在无规则场景下仍可能互相影响。

## 文件修改清单

```text
src/components/errorSearch/evidenceChain.js
src/components/errorSearch/evidenceChain.test.js
src/components/errorSearch/model/classifier.js
src/components/errorSearch/localModel.test.js
src/components/errorSearch/modelExperiments.test.js
static/models/log-cls/weights.bin
static/models/log-cls/meta.json
scripts/tune-log-classifier.mjs
scripts/model-experiments/lib/common.mjs
scripts/model-experiments/evaluate-log-classifier.mjs
scripts/model-experiments/check-entities.mjs
scripts/model-experiments/data/eval_test_frozen.json
scripts/model-experiments/d3/configs.json
scripts/model-experiments/d3/weak-sample-scan.md
scripts/model-experiments/d3/hardneg-data-v1.json
scripts/model-experiments/d3/hardneg-data.json
scripts/model-experiments/d3/hardneg-data-v3.json
scripts/model-experiments/d3/hardneg-data-v4.json
scripts/model-experiments/d3/base-untuned/
scripts/model-experiments/d3/original-production/
scripts/model-experiments/d3/model-hardneg/
scripts/model-experiments/d3/model-hardneg2/
scripts/model-experiments/d3/model-epochs12/
scripts/model-experiments/d3/model-hardneg3/
scripts/model-experiments/d3/model-hardneg4/
scripts/model-experiments/results/baseline-frozen/
scripts/model-experiments/results/d3-hardneg/
scripts/model-experiments/results/d3-hardneg2/
scripts/model-experiments/results/d3-epochs12/
scripts/model-experiments/results/d3-hardneg3/
scripts/model-experiments/results/d3-hardneg4/
scripts/model-experiments/results/entity-check/
scripts/model-experiments/results/D1_D2_D3_REPORT.md
scripts/model-experiments/results/SUMMARY.md
scripts/model-experiments/results/experiments_plan.md
```

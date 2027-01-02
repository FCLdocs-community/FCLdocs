# D4.1 独立验证与可靠性收尾报告

- 日期：2027-01-02
- 范围：仅验证 D4 实际效果并修复已证明的可靠性问题；未重新训练、未修改模型权重/特征维度/标签数、未重构证据链架构、未扩大块类型/关系图引擎。
- 模型权重：`static/models/log-cls/weights.bin` sha256=`4ec8aa26f61c6a76d9892dd987dd43e65367bf0c86d356caa6a7b973a183018f`（与改造前一致）

## 1. Holdout 数据集数量、隔离检查与盲审准备

数据：`scripts/model-experiments/data/holdout_v1.json`（未改动）

- 实际样本 151 条，151 个唯一 id，85 个 group（与声明一致）；全部为 manifest `test` split，manifest 缺失 0。
- 整 group 留出：部分 group 数 0；非 test split 样本 0。
- 隔离检查：
  - 与 `eval_test_frozen.json` 重叠：id 0、group 0；
  - 与审计批次 `plan.json` usedIds 重叠：id 0；
  - 与人工审计产物（`predictions_audit.jsonl` / `audit_template.jsonl`）重叠：id 0、group 0；
  - 在仓库其他文件（测试、fixture、数据集、脚本）中引用 holdout id：0（扫描排除 manifest/holdout 自身和本次 d4 审计产物）。
- 重复检查：
  - `bundles.jsonl` 元数据缺失 0、`server=true` 0、`duplicate=true` 0；
  - holdout 内共享代表性 example 的重复组 28（涉及 84 条），但全部在**同一 group 内**（跨 group 重复 0），这是近重复分量整组留出的预期现象；
  - 与 train/val 相同的 example 行 2 条（98x7hZ、sf5N3Y 对应训练样本 YqPjf8 的同一通用行 `Suspicious classes: ...`）；抽查三份 bundle 原文，行级 Jaccard 约 0.26–0.31，不是整份重复日志；group 隔离仍为 0 交叉。
- 标签状态：151/151 仍为 `pending_audit`，未自动填充任何标签。
- 盲审准备：
  - 生成独立盲审文件 `scripts/model-experiments/results/d4/holdout_v1_blind_audit.jsonl`（151 行）；
  - 每行只含 `id`、`group`、`bundlePath`、`allowedLabels` 和空白待填的 `label` / `evidenceLines` / `notes` / `reviewer` / `reviewedAt` / `auditStatus`；
  - **不包含**模型/规则预测、参考类别、manifest example、session 结构标记或根因结论；
  - 允许标签：`confirmed_root_cause`、`multiple_candidates`、`multi_session`、`unclear`、`insufficient_evidence`；
  - 附 `holdout_v1_blind_audit_README.md` 说明盲审规则；
  - 完整性落盘：`holdout_v1_integrity.json` / `.md`。

## 2. Session 分段压力测试结果

数据：`session-stress-results.json` / `.md`；用例：`session-stress-cases.mjs`；runner：`run-session-stress.mjs`。

覆盖类型：

- 同秒多次重启（不同错误、相同错误且两边都有退出码）
- 缺失退出码（有/无 lifecycle progress）
- 多个 hs_err（不同 pid、同 pid 重复、exit 后同/不同 pid）
- 日志轮转但无进程重启
- 不完整启动记录（只有启动标记 / 只有启动器 preamble 无启动标记）
- 多进程日志拼接（正常后崩溃、重复导出）
- 无法确定 hs_err / crash report 与 latest.log 归属
- launcher 退出后清理尾部行

统计（25 个用例 = 17 个合成 + 8 个真实已知非 holdout bundle）：

| 类别 | 数量 |
| --- | ---: |
| 正确分段 | 23 |
| 错误合并 | 0 |
| 错误拆分 | 0 |
| 无法确定归属（按预期保留 sessionAmbiguity） | 2 |

发现并做了最小修复的 4 个具体错误模式（均在 `sessions.js`，未加宽泛正则）：

1. **同秒重启被误当重复导出合并**：原逻辑仅凭相同启动时间 + 同启动标记就合并。现在退出后再次启动先按新会话切开，只有“实质错误/事件行内容重叠且不是两个会话都带独立退出码”才合并为重复导出；同秒重启即使错误文本相同、双方都有退出码也不再合并。
2. **无启动标记时不同 pid 的多个 hs_err 被错误合并**：现在只要 hs_err pid 与当前会话已知 pid 不同就切分新会话，不再要求会话已有启动标记。
3. **退出码后不同 pid hs_err 被误标歧义**：歧义判定不再跨越已明确 `hasExit` 的会话；报告/日志相邻歧义只在双方都没有明确退出码时保留。
4. **launcher 退出后的清理尾部制造伪会话**：真实样本 5NOGly / VmWGdA / d1A7D4 中 `Java Exit code: 0` 后的 `[DEBUG] Free done` / `▷ 游戏进程结束` 被当成新进程，产生空的 unknown session-2，进而使模型评分节点数掉到 0。现在这些尾部行明确续接当前已退出会话。

修复后重新运行压力 runner：25/25 匹配预期（23 正确分段 + 2 预期歧义；错误合并/拆分/状态不一致均为 0）。

## 3. 模型评分策略的实际变化与验证限制

改造前已完成的变化（D4）没有重新训练或改权重：

- `classifier.js` 对相同归一化行签名只评分一次；去掉 `max + 0.005*hits` 的按次数累加，改为 `max + 0.002 * min(不同签名支持数, 3)`；
- 节点/结果标记 `calibrated=false`、`scoreKind='uncalibrated-model-score'`；
- `arbitration.js` 规则唯一根因不覆盖、接近规则候选时模型辅助排序、模型-only 标记 provisional、冲突保留双方来源。

本轮验证（诊断，不是准确率结论）：`validate-model-scoring.mjs` -> `model-scoring-validation.json` / `.md`，复用 D1–D3 冻结预测的同一批 265 条可读取样本，未重跑训练/未改权重：

- 评分节点总数：5110 → 4744（减少 366，7.2%）；平均每样本 19.28 → 17.90；
- 出现重复节点跳过的样本 73，累计跳过重复节点 247；评分节点减少的样本 90；
- 评分为 0 的样本：改造前 5 → 改造后 5（未出现新增模型评分缺失）；模型评分元数据 265/265 齐全，结果全部标记未校准；
- 规则主权：当前 pipeline 顶层来源 rule 257 / model 0 / none 8（改造前 rule 261 / model 0 / none 0），规则存在时模型越权覆盖 0；
- 接近候选模型辅助排序触发 25 条；模型-only provisional 在此批诊断中为 0（由单元测试覆盖）；needsConfirmation 109 条；
- 弱参考粗类匹配（非金标）：改造前 91/253，改造后 97/247；两组分母不同且参考噪声高，**不作为准确率提高结论**。

验证限制：holdout 仍为 `pending_audit`，不能说模型评分准确率提高；tie-break 是否真正改善排序需要人工盲审；max 聚合仍保留（模型职责为辅助，重复节点去重和取消次数加分是降噪手段）；真实日志验证还发现上述 launcher 尾部伪会话问题并已修复，说明 session 修复对模型评分有实际影响。

## 4. 事实接口和块级证据审查结果

数据：`audit-d4-invariants.mjs` -> `d4-invariants-audit.json` / `.md`；检查 20 个已知非 holdout 真实 bundle（8 个压力样本 + 12 个审计 plan 真实样本），只读，不遍历 HDD。

- 块级证据：119 个（`java_exception=101`、`jvm_crash=7`、`missing_dependencies=6`、`mixin_failure=5`），事实 745 条；
  - 块范围/成员行非法 0；fact.sourceLine 越界 0；跨 session 块 0；成员节点归属错误 0；重复 memberNodeIds 0。
- 关系边：47 条（其中兼容保留的 `reports` 结构边 8 条）；未知因果类型 0；缺 basis 0；缺 sourceLines 0；跨 session 边 0。
- 根因不确定性：`rootCandidates` 合计 131 个；`rootCauseAmbiguous` 样本 4 个；`rootCauseAmbiguous` 与候选数 >1 标志不一致 0；rootCause 不在 rootCandidates 0；rootCause 原文行回溯失败 0。
- 事实接口：20 个样本均有 factInterface；事实值与旧扁平字段不一致 0；`sourceLine` / `sourceRaw` 与原文对应不一致 0；`getFact` 取值一致。
- 模板剩余旧扁平字段依赖（静态统计）：`session_lock` 分支已迁移到 `getFact`；仍有 18 个旧字段被其他模板分支直接读取：`logHasModsToml:14`、`logHasLatestLog:13`、`logHasMobileGlues:11`、`logHasCrashReports:7`、`logHasFabricApi:4`、`logHasFabricModJson:3`、`logHasNeoForge:3`、`logHasFabricLoader:3`、`logHasUnsatisfiedLinkError:3`、`logHasAlwaysPreTouch:3`、`logHasForgeWord:2`、`logHasTieredStop:2`，其余 `logHasLibcSo`、`logHasFabricLanguageKotlin`、`logHasReplayPid`、`logHasKnot`、`logHasPortingLib`、`logHasInvalidMixin` 各 1。按需求不做一次性全部迁移，本轮未修改这些模板分支。
- 未发现需要修复的块/事实/关系完整性错误；未扩大块类型覆盖范围。

## 5. 实际修改文件和原因

生产代码仅改一个文件：

- `src/components/errorSearch/sessions.js`：最小修复 4 个 session 边界可靠性问题（同秒重启重复导出区分、不同 pid hs_err 切分、已退出会话歧义判定、launcher 退出清理尾部续接）。

新增测试：

- `src/components/errorSearch/sessionsStress.test.js`：17 个合成 session 压力用例（逐用例断言）。
- `src/components/errorSearch/blindAudit.test.js`：3 项盲审清单完整性与无预测污染断言。
- `src/components/errorSearch/factInterface.test.js`：新增 1 项迁移事实与旧字段/sourceRaw 一致性测试。

新增验证脚本与产物（不进入生产运行链路）：

- `scripts/model-experiments/session-stress-cases.mjs`
- `scripts/model-experiments/run-session-stress.mjs` -> `results/d4/session-stress-results.json` / `.md`
- `scripts/model-experiments/build-blind-audit.mjs` -> `results/d4/holdout_v1_blind_audit.jsonl` / `holdout_v1_blind_audit_README.md`
- `scripts/model-experiments/verify-holdout.mjs` -> `results/d4/holdout_v1_integrity.json` / `.md`
- `scripts/model-experiments/validate-model-scoring.mjs` -> `results/d4/model-scoring-validation.json` / `.md`
- `scripts/model-experiments/audit-d4-invariants.mjs` -> `results/d4/d4-invariants-audit.json` / `.md`
- `scripts/model-experiments/results/d4/D4_1_VALIDATION_REPORT.md`（本文件）

未修改：模型权重/meta、特征维度/标签数、holdout_v1.json、既有规则与块类型集合、原有未提交的其他用户修改。

## 6. 新增测试及完整测试结果

- 本轮新增测试：21 项（sessionsStress 17 + blindAudit 3 + factInterface 新增 1），全部通过。
- 全仓 `yarn test`：26 个测试文件，1429 项全部通过（此前 D4 结束时为 1408 项，增加 21 项）。
- 定向 ESLint（本轮新增/修改文件）：0 错误 0 警告。
- 未执行：`yarn build`（遵守不擅自生产构建）、未重新训练/未重跑 D1–D3 训练流程、未自动填充人工盲审标签、未对 holdout 做系统预测调参。
- 真实日志验证：session 压力 runner 8 个已知真实 bundle 全部符合预期；模型评分诊断 265 个冻结样本全部可读；完整性审查 20 个非 holdout 真实 bundle 全过。

## 7. 尚未解决的问题与状态区分

### 已通过代码测试

- 17 个 session 合成压力用例、盲审清单隔离/无预测测试、事实接口与旧字段一致性测试，以及全仓 1429 项测试全部通过。

### 已通过真实日志验证（非人工盲审）

- 8 个已知真实 bundle 的 session 分段与预期一致（01nVRB/0HQEKy/05NAEK/0GJUJS/00tIv8/0BMh24/PcdR83/8eFiY6）；
- 另外通过修复真实日志 5NOGly/VmWGdA/d1A7D4 暴露的 launcher 尾部伪会话问题；
- 20 个非 holdout 真实 bundle 的块/事实/关系/根因不变量 0 失败；
- 265 个冻结样本的模型评分诊断完成（可见评分减少与规则主权保持，但不是准确率验证）。

### 已通过人工盲审

- 无。holdout-v1 151 条均为 `pending_audit`；本轮只生成盲审清单，尚未有人工审核结果；不把规则/模型/回归 fixture 当 ground truth。

### 尚未验证 / 遗留风险

1. holdout 人工盲审未完成，明确根因/多候选样本数仍为 0（待审），不能宣称真实泛化准确率。
2. Session 分段仍是启发式：同秒重启且缺失退出码、且错误内容完全相同的情况可能无法与重复导出区分；其他启动器的非标准退出尾行可能产生新的伪会话；无法判断时继续保留 `sessionAmbiguity`，后续应按真实样本最小修复而非扩大正则。
3. 模型辅助排序触发了 25 条，但其排序是否正确没有人工标签验证；max 聚合未废除，模型分数量级不可解释为概率；pipeline none 从 4 增至 8（session 隔离/规则变化影响，需后续观察）。
4. 模板仍有 18 个旧扁平字段依赖，事实接口迁移仍是渐进的；块类型和关系覆盖维持现有范围，没有扩大。
5. 本轮真实日志验证都来自非 holdout 已知样本；holdout 未参与调参/fixture，也未执行系统预测评估。

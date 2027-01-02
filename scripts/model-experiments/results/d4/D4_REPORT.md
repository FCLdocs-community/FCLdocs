# D4 证据组织与因果关系升级报告

- 执行日期：2027-01-02
- 项目：`FCLdocs-community/FCLdocs`
- 生产模型：`static/models/log-cls/weights.bin` / `meta.json` 未改动，架构 / 维度 / 标签数保持不变（`architecture=evidence-chain-v1`、`dim=16384`、`labels=154`）
- 执行约束：未重新训练、未扩大特征维度、未新增标签、未引入 ML 框架、未执行生产构建、未 commit/push
- 工作区说明：开始前 HEAD 为 `d85e0265`（branch `main`），工作区已有未提交改动（`plan.json`、`batch-9.json`、`entityLabels.js`、`evidenceChain.js`、`logAuditRegression.test.js`、`matcher.js`、`searchPipeline.js`、`solution/extractor.js`、`solution/templates.js`）。D4 在其上增量修改，未覆盖/回退已有改动；`entityLabels.js`、`matcher.js`、`logAuditRegression.test.js`、`plan.json`、`batch-9.json` 本轮未再改动。

## 一、现状审查

改造前实测：

- `evidenceChain.js` 已有行级候选节点、Caused by 线程上下文关联、`causeDepth`、按 kind/severity 权重选根因，但没有 session 归属字段；`collectCandidateNodes` 的去重是整份文本级，跨运行同名异常会互相覆盖。
- `matcher.js` 的 `latestLogSession` 只在 `===== xxx.log =====` 文件头 + 少量时间启发式里取最后一段，证据链、实体抽取和根因回选仍直接读整份文本。
- 没有块级证据；Mixin / 缺失依赖 / 异常栈 / hs_err 的事实需要在模板或实体层重新猜。
- `edges` 只有 `caused_by` / `reports` / `result_of`，没有 `triggers` / `consequent_of` / `suppressed_by` / `correlated_with`，也没有来源行和 basis。
- 没有独立 holdout，只有 D1–D3 已用于评估的 `eval_test_frozen.json`。
- `classifier.js` 对节点逐行评分并做 `max + 0.005*hits` 聚合；重复次生异常会按出现次数加分；模型分数没有“未校准”语义；`arbitration.js` 没有规则接近候选的模型辅助排序，也没有模型-only provisional 标记。
- `solution/extractor.js` 输出大量扁平字段（`e.sessionLock`、`e.logHasSessionLock` 等），`solution/templates.js` 在 session_lock 分支直接读取这些字段。

已有能力与真正缺失项已区分：候选收集、Caused by 线程隔离、规则主权、模型冲突记录是已有功能；session 隔离、块级证据、类型化关系、独立 holdout、模型职责边界、稳定事实接口是本轮补齐项。

改造前基准：`scripts/model-experiments/results/d4/pre-d4-baseline.json`（6 个重点测试文件 274 项通过；模型基准复用 D1–D3 的 `baseline-frozen/eval.json`：model-only Top-1 28.23%、pipeline Top-1 35.89%，未重跑模型评估）。

## 二、Session 分段（D4.1）

实现：`src/components/errorSearch/sessions.js`

- 边界信号：`Loading Minecraft ... with ...`、`ModLauncher running/starting`、`Launching target '...'`、`Setting user`、`Starting minecraft server version` 启动标记；`OpenJDK exited with code` / `Process exited with status: exit code/status` / `Java Exit code` / `游戏进程结束：退出码` 退出标记；`hs_err` 头（`# A fatal error...` / insufficient memory / Internal Error）；`---- Minecraft Crash Report ----`；`===== file.log/txt =====` 日志轮转文件头；不改用普通时间戳或文件名单独判断重启。
- 重复导出合并：同 hs_err pid、同启动时间+同类启动标记、崩溃报告/日志之间的 pid 互证或日志时间全部不晚于崩溃时间（允许 3 秒写入取整）会合并为同一会话；`===== latest.log =====` 等轮转但无新启动/退出时只更新 `sourceFile`，不拆会话。
- 歧义：崩溃报告/ hs_err 与启动日志相邻但没有 pid/时间/退出证据时，不强行并入；两个会话都标记 `ambiguous`，写入 `ambiguities[type=session_ambiguity/session_attribution]`，节点 `sessionId=null`、`sessionStatus='ambiguous'`、`sessionCandidates` 保留双方。
- 缺失启动标记：单段日志保留唯一会话但 `status='unknown'`，节点 `sessionId=null`、`sessionStatus='unknown'`。
- 节点新增字段：`sessionId`、`sessionStatus`、`sessionKey`（内部比较用）、`sessionCandidates`、`sourceFile`。
- 根因隔离：`selectRootCause` 只比较诊断会话（默认最后会话）内节点；`buildEvidenceChain` 只在诊断会话内选根因；`classifyLog` 只对诊断会话节点评分；`analyzeLog` 将证据链外的文本按行号空白化提取，保留原行号同时隔离旧会话；旧会话节点仍保留在 `chain.nodes` / `classification.evidenceNodes` 作为历史。`alignRootCause` / `applyFinalEvidence` 收到的是会话作用域节点与文本。
- 修复的边界细节：退出码后同一 pid 的重复 hs_err 正文续接同一会话；报告/日志时间差 1–3 秒可合并；崩溃报告段只剩重复栈帧时不再把 pool 缩成 stacktrace。

测试：`sessions.test.js` 11 项（单次运行、混合两次运行、旧 fatal+新正常、旧正常+新崩溃、hs_err+latest 歧义、时间证据同次运行、轮转不重启、缺启动标记、多次交错、重复导出合并、同 pid hs_err 合并）+ `sessionIsolation.test.js` 6 项（进入 buildEvidenceChain/classifyLog/analyzeLog 的隔离、歧义暴露、缺标记、轮转、跨会话边禁止）。全部通过。

## 三、块级证据（D4.2）

实现：`src/components/errorSearch/evidenceBlocks.js`，接入 `buildEvidenceChain`（`chain.blocks`）与 `classifier.js`（`evidenceChain.blocks`）。

- 结构：`blockId`、`kind`、`startLine`、`endLine`、`members`（成员行号）、`memberNodeIds`（引用行级节点）、`facts[{key,value,sourceLine}]`、`sessionKey/sessionId/sessionStatus/sessionCandidates/sourceFile`、`confidence`。行级节点保留，并回填 `node.blockIds`。
- 支持块类型与边界：
  - `mixin_failure`：`Mixin apply failed` / `Critical injection failure` / InvalidInjectionException / MixinApplyError 等起始；只吞 Mixin/Target/Reason/from mod/栈帧/嵌套异常等明确续行，最多 40 行，空行或新日志行停止。
  - `missing_dependencies`：`Missing or unsupported mandatory dependencies`、`Incompatible mods found!`、`Mod resolution failed` 起始；收集 Mod ID/Requested by/Expected range/Actual version/requires...missing 等续行，最多 80 行。
  - `java_exception`：异常头起始，只吸收 栈帧/Caused by/Suppressed/... more/缩进续行，最多 120 行；支持外层异常与嵌套 cause 事实。
  - `jvm_crash` / `jvm_internal_error`：hs_err 头 / Internal Error 起始；到进程退出、新文件头、下一个 hs_err 头或最多 260 行；提取 signal、pid、Problematic frame/module/kind、native/java frame、OOM 明细、allocBytes、-Xmx、internalError、fatalError 等。
  - `loader_failed`：Fabric/Quilt 加载失败报告块。
- 边界规则：不跨 session；空行后没有明确结构续行就结束；普通日志行、新时间戳日志行不会因相邻被并入。块评分不参与根因权重，重复堆栈/次生异常不会因 `members.length` 获得更高根因权重。
- 测试：`evidenceBlocks.test.js` 7 项（Mixin、缺失依赖、Java 异常栈、hs_err、Internal Error、边界不吞日志/不跨 session、重复成员不抬权）。

## 四、类型化因果关系（D4.3）

实现：`src/components/errorSearch/relations.js` + `evidenceChain.js` 接入 + `selectRootCause` 会话过滤。

- 关系类型：`caused_by`、`triggers`、`consequent_of`、`suppressed_by`、`correlated_with`（导出 `RELATION_TYPES`）。
- 建立依据：
  - `caused_by`：同线程/单未闭合链的 Java `Caused by`，`basis='java-caused-by'`，带 `sourceLines:[parent,node]`。
  - `suppressed_by`：明确 `Suppressed:` 行指向主异常，`basis='java-suppressed'`；只按明确行建立，不进入 Caused by 深度链。
  - `triggers` + `consequent_of`：进程退出行与同会话前一个实质致命节点，`basis='process-exit'`，双向各一条。
  - `correlated_with`：同一结构化块内多个异常成员且没有因果路径时建立，`basis='same-structured-block'`，带 `blockId` 和双方行号；不按相邻行随意建边。
  - `reports` 保留为报告结构边，附 `basis='crash-report-contains'`。
- 根因选择改进：
  - 优先沿明确 `caused_by` 追到因果叶子（限制在最终现场 pool 内，防止 Recovery reason 等附录复活）。
  - `consequent_of` / `role=result` 结果节点不能自动成为根因。
  - Suppressed 子树（含其下嵌套 Caused by）即使更深也不能覆盖同现场直接异常。
  - 无法互相归因的多个候选保留到 `chain.rootCandidates` 并标记 `rootCauseAmbiguous`。
  - 显式关系不足时继续使用原 kindWeight/sevWeight/规则主权兼容后备；模型分数不能改写已确定的规则根因。
  - 跨 session 不建边，`sanitizeRelations` 过滤跨会话边。
- 测试：`relations.test.js` 9 项（关系类型、Caused by 来源、Suppressed 子树、退出码关系、块内 correlated、相邻不建边、多候选歧义、模型不覆盖规则根因、跨会话无因果）。

## 五、独立留出集与盲测机制（D4.4）

实现：`scripts/model-experiments/build-holdout.mjs`、冻结数据 `scripts/model-experiments/data/holdout_v1.json`、报告 `scripts/model-experiments/results/d4/holdout_v1.md`。

- 数据来源：manifest `test` split 的近重复 group 整组冻结；排除 D1–D3 冻结评估（284 条）、审计批次 plan usedIds（750 条）、人工审计 predictions 占用 id 所在 group；限制 `groupSize<=8`；按类别轮询抽取，目标 150 条，种子 20270201。
- 结果：151 条样本 / 85 个 group；整 group 留出，无 train/frozen/audit 交叉；`labelAuditStatus='pending_audit'`，`labelStatus='pending_audit'`。
- 保留特殊样本：多 session 歧义 9 条（`structure='multi_session_ambiguous'`, `flags=['multi_session_ambiguous']`）；无法判断 11 条（`bundle_not_readable` 或 `unjudgeable_reference`，参考类别为其他/未知）；未删除任何样本。
- 持续留出：`reserveHoldoutFromBatch(batchIds, manifest, existingHoldout, {ratio:0.1})` 按 manifest group 整组预留约 10%，已有 holdout group 不会再次入选；CLI 支持 `--reserve-batch <batch.json> --ratio 0.1` 追加版本记录。
- 报告口径：明确根因 / 多候选样本需人工盲审标签，目前待审计数为 0；结构分类已报告。复用 `evaluate-log-classifier.mjs --sample-file data/holdout_v1.json --split test`（未执行评估，避免把留出集用于调参）。
- 测试：`holdoutDataset.test.js` 4 项（版本/来源/标签状态、整 group 隔离、歧义/无法判断保留、后续批次 10% 整组预留）。

## 六、模型职责调整（D4.5）

先分析再修改：`scripts/model-experiments/analyze-model-role.mjs` -> `results/d4/model-role-analysis.json` / `.md`（复用 D1–D3 冻结预测，未重跑模型）。

- 调用频率：265 条可分类样本合计节点评分 5110 次，按 Top-5 约 25550 次标签分数评估；平均评分 19.28 节点/日志，中位 24，172 条触达 24 上限；候选平均 55.55 条。
- 分数分布：≥0.95 占 179/265（67.5%），高度饱和且未校准。
- 贡献：pipeline 最终来源 rule 261 条、model 0 条、none 4 条；规则/模型冲突 217 条（81.9%）。

修改：

- `classifier.js`：同一归一化行签名重复节点只评分一次（`modelScoring.skippedDuplicateNodes`、实际 `scoredNodes` 下降）；聚合去掉按 hits 累加，改为 `max + 0.002 * min(不同签名支持数, 3)`；结果与节点分数标记 `calibrated:false`、`scoreKind='uncalibrated-model-score'`；模型只评分诊断会话节点。
- `arbitration.js`：
  - 规则已有唯一/拉开差距的根因时不参与覆盖（`modelRole='conflict-record'` 或 `not-needed`）。
  - 多个规则候选分数差距 ≤10% 且模型首选命中其中非首位候选时，允许模型辅助排序（`modelAssisted:true`、`modelAssist`），仍标为规则候选、不把模型分数当概率。
  - 规则无候选、仅有模型候选时标记 `provisional:true`、`needsConfirmation:true`、原因说明仅供参考、`modelRole='provisional-candidate'`。
  - 冲突对象保留双方来源（`ruleSource/modelSource`）、模型分数未校准字段、`bothEvidencePreserved:true`，不改变规则优先顺序。
- 测试：`modelDuty.test.js` 6 项 + 原有 `arbitration.test.js` / `localModel.test.js` / `searchPipeline.test.js` 全部通过。

## 七、层间事实接口（D4.6）

实现：`src/components/errorSearch/factInterface.js`。

- `buildFactInterface` 输出 `{version:1, facts, evidence, sessions, relations, ambiguities}`；事实来自注册表（session.lock / logHas* 等），每条带 `sourceLine`、`sourceRaw`、`derived`、`confidence`；证据含行节点与块；关系带 basis/sourceLines；歧义来自 session 分段。
- `extractor.js` 末尾挂载 `e.factInterface`，旧扁平字段全部保留；`analyzeLog` 用 `enrichFactInterface` 补入当前会话证据、块、关系、会话和歧义。
- `templates.js` 的 `session_lock` 分支改为通过 `getFact(e, ...)` 消费稳定事实，并兼容没有 `factInterface` 的旧实体；其他模板暂保持旧接口，后续逐步迁移。
- 测试：`factInterface.test.js` 5 项（extractor version=1 与来源行、模板等价与旧实体兼容、enrich 证据/块/会话/关系、歧义进入接口、analyzeLog 输出含当前会话证据与关系）。

## 八、修改文件清单

新增 D4 源码与测试：

```text
src/components/errorSearch/sessions.js + sessions.test.js
src/components/errorSearch/sessionIsolation.test.js
src/components/errorSearch/evidenceBlocks.js + evidenceBlocks.test.js
src/components/errorSearch/relations.js + relations.test.js
src/components/errorSearch/factInterface.js + factInterface.test.js
src/components/errorSearch/modelDuty.test.js
src/components/errorSearch/holdoutDataset.test.js
scripts/model-experiments/build-holdout.mjs
scripts/model-experiments/analyze-model-role.mjs
scripts/model-experiments/data/holdout_v1.json
scripts/model-experiments/results/d4/
  pre-d4-baseline.json
  model-role-analysis.json
  model-role-analysis.md
  holdout_v1.md
  D4_REPORT.md
```

D4 修改的既有文件：

```text
src/components/errorSearch/evidenceChain.js   session/块/类型化边/根因因果回选/跨会话隔离
src/components/errorSearch/model/classifier.js session 评分、重复节点去重聚合、未校准标记、blocks/relations 输出
src/components/errorSearch/searchPipeline.js  会话作用域诊断、节点过滤、事实接口 enrich（保留原有未提交改动）
src/components/errorSearch/arbitration.js    模型职责与 provisional/辅助排序/冲突来源
src/components/errorSearch/solution/extractor.js 挂载 factInterface（保留原有未提交改动）
src/components/errorSearch/solution/templates.js session_lock 通过 getFact 消费事实（保留原有未提交改动）
```

工作区原有但本轮未再修改：`src/components/errorSearch/entityLabels.js`、`matcher.js`、`logAuditRegression.test.js`、`scripts/model-experiments/results/log-extraction-audit/plan.json`、`batch-9.json`。

## 九、回归情况

- 新增测试：48 项（sessions 11、sessionIsolation 6、evidenceBlocks 7、relations 9、modelDuty 6、factInterface 5、holdoutDataset 4），全部通过。
- 原有测试：`src/components/errorSearch` 全套 20 文件 1378 项通过；全仓库 `yarn test` 24 文件 1408 项全部通过（含原有 1360 项）。
- Lint：改动文件定向 ESLint 0 错误 0 警告；全仓 `yarn lint` 0 错误，43 条既有警告均在未改动文件（docusaurus.config.js、scripts/build-fault-kb.mjs、scripts/tune-log-classifier.mjs、AboutSite/index.jsx）。
- 未执行：`yarn build`（按约束不擅自生产构建）；未重跑 D1–D3 模型基准/训练流程；未对 holdout 跑评估（标签尚未人工盲审，避免把留出集用于调参）；未 commit/push。
- 额外真机日志只读抽检（不写盘、只通过已知 bundle 路径读取）：01nVRB / 0HQEKy / 05NAEK / 0GJUJS / 00tIv8 / 0BMh24 / PcdR83 / 8eFiY6，验证重复导出合并、同次崩溃报告与 latest.log 时间关联、hs_err 重复副本同会话、以及不再把 stacktrace 误当根因。

## 十、风险和遗留问题

1. holdout-v1 只完成冻结与结构标记，根因标签仍为 `pending_audit`；明确根因/多候选样本数量目前不能给出真实人工结论，需要后续盲审补齐后再报告泛化能力。当前 151 条中 9 条多 session 歧义、11 条无法判断/不可读参考。
2. Session 分段仍是基于日志标记与有限时间/pid 关联的启发式；真实 bundle 文件拼接顺序、缺失退出码、跨天时间戳、同秒多次重启等极端情况可能仍需要新证据规则。歧义会暴露在 `sessionAmbiguity`，但 UI 目前只通过字段暴露，没有新增确认交互。
3. 因果关系是“类型化边 + 局部因果追溯”，不是完整图引擎；`rootCauseAmbiguous` 与 `rootCandidates` 已保留多候选，但对外单值 `rootCause` 仍按兼容接口给一个首选，调用方需读取 `rootCauseAmbiguous` 才能呈现歧义。
4. 模型评分修改未在冻结测试集上重跑指标（遵守“不重复 D1–D3 模型基准评估”），其 pipeline 影响主要通过单测与已有回归覆盖；需要在独立 holdout 盲审后验证。
5. 层间事实接口目前迁移了 session_lock 模板路径与 logHas* 事实，其余模板仍读取旧扁平字段；`factInterface` 是渐进迁移接口，不宣称已彻底解耦。
6. 块级证据覆盖的是明确结构类型（Mixin/缺失依赖/Java 异常/JVM 崩溃/加载器失败），其他多行错误类型尚未建块；不阻止后续按同一机制扩展。

## 最终判断

D4 在以下方面有可验证的实质提升：

- 跨运行日志隔离：session 分段进入证据节点、模型评分、根因选择和 pipeline 诊断文本作用域，并有混合运行/旧 fatal/新正常/新崩溃/歧义/轮转/缺标记/交错等测试与真实 bundle 抽检。
- 证据组织：行级证据保留，新增可追溯块级证据与类型化事实，且块成员数量不抬根因权重。
- 根因判断可靠性：显式关系优先于严重度排序，Suppressed 子树/退出结果节点/报告附录不会误当根因，跨会话不建因果边，多候选保留歧义，同时保留规则主权与原有专家权重后备。

不宣称仅凭测试数量完成架构升级：holdout 标签未审、session 启发式与模型评分变化尚需后续盲审/独立评估验证；上述风险和遗留问题即为未完成边界。

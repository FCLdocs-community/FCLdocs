# D4.2 Facts Schema 完整迁移报告（旧扁平字段清零）

- 日期：2027-01-02
- 目标：删除 18 个旧扁平字段及所有兼容层、双写逻辑、fallback、代理接口；所有模板消费者迁移到 Facts Schema；功能与证据语义不丢失。
- 结论：模板旧扁平字段引用 **0**；extractor 旧扁平事实写入 **0**；兼容层/fallback **已删除**；迁移前后 28 条语料输出与事实快照 **0 差异**；全仓测试通过。

## 1. 原 18 个旧扁平字段完整迁移表

迁移方式统一为：`extractor` 不再写入 `e.<field>`；`templates.js` 改为 `getFact(e, "<key>", false)`；事实由 `factInterface.js` 直接从日志原文计算并进入 `entities.factInterface.facts`。

| 字段 | 迁移前使用位置（templates.js 次数） | 新 Schema 对应字段 | 语义差异 | 迁移状态 |
| --- | --- | --- | --- | --- |
| `logHasModsToml` | 14 | `facts[key=logHasModsToml]` | 无（存在=true；缺失由调用方默认 false） | 已迁移 |
| `logHasLatestLog` | 13 | `facts[key=logHasLatestLog]` | 无 | 已迁移 |
| `logHasMobileGlues` | 11 | `facts[key=logHasMobileGlues]` | 无 | 已迁移 |
| `logHasCrashReports` | 7 | `facts[key=logHasCrashReports]` | 无 | 已迁移 |
| `logHasFabricApi` | 4 | `facts[key=logHasFabricApi]` | 无 | 已迁移 |
| `logHasFabricModJson` | 3 | `facts[key=logHasFabricModJson]` | 无 | 已迁移 |
| `logHasNeoForge` | 3 | `facts[key=logHasNeoForge]` | 无 | 已迁移 |
| `logHasFabricLoader` | 3 | `facts[key=logHasFabricLoader]` | 无 | 已迁移 |
| `logHasUnsatisfiedLinkError` | 3 | `facts[key=logHasUnsatisfiedLinkError]` | 无 | 已迁移 |
| `logHasAlwaysPreTouch` | 3 | `facts[key=logHasAlwaysPreTouch]` | 无 | 已迁移 |
| `logHasForgeWord` | 2 | `facts[key=logHasForgeWord]` | 无 | 已迁移 |
| `logHasTieredStop` | 2 | `facts[key=logHasTieredStop]` | 无 | 已迁移 |
| `logHasLibcSo` | 1 | `facts[key=logHasLibcSo]` | 无 | 已迁移 |
| `logHasFabricLanguageKotlin` | 1 | `facts[key=logHasFabricLanguageKotlin]` | 无 | 已迁移 |
| `logHasReplayPid` | 1 | `facts[key=logHasReplayPid]` | 无 | 已迁移 |
| `logHasKnot` | 1 | `facts[key=logHasKnot]` | 无 | 已迁移 |
| `logHasPortingLib` | 1 | `facts[key=logHasPortingLib]` | 无 | 已迁移 |
| `logHasInvalidMixin` | 1 | `facts[key=logHasInvalidMixin]` | 无（保留最终 Mixin 现场覆盖语义） | 已迁移 |

同时删除了以下旧扁平事实字段（共 26 个旧 key，全部只保留在 Facts Schema）：

- session.lock 组（7）：`sessionLock`、`logHasSessionLock`、`sessionLockInvalid`、`sessionLockCls`、`sessionLockCall`、`sessionLockBackup`、`sessionLockServer`
- 派生字段（1）：`logHasModMetaFile`

## 2. 新 Schema 字段定义

`entities.factInterface`（版本 1）：

```js
{
  version: 1,
  facts: [{
    key: string,          // FACT_KEYS 中 26 个稳定事实键之一
    value: boolean|string,
    sourceLine: number,   // 1-based；找不到为 0 且 derived=true
    sourceRaw: string,    // 来源原文行
    derived: boolean,     // 是否无直接来源行
    confidence: number,   // 有来源行 0.95，派生 0.6
  }],
  evidence: [ { kind: 'node'|'block', sourceLine, raw/facts, ... } ],
  sessions: [...],
  relations: [...],
  ambiguities: [...],
}
```

职责边界：

- `buildFactInterface` 只从日志原文（及 `type=session_lock` 等已有非旧事实上下文）计算 facts，不再读取 `entities[key]` 旧字段。
- `getFact(entities, key, fallback)` **只读取** `entities.factInterface.facts`，缺失时直接返回调用方传入的默认值；**不存在 legacy fallback**。
- `enrichFactInterface` 只补全 evidence/sessions/relations/ambiguities，不改写或双写任何旧字段。
- `sourceLine/sourceRaw/derived/confidence` 全部保留，`FACT_KEYS` 导出 26 个稳定键供审计与校验。

## 3. 模板与消费者迁移情况

- `src/components/errorSearch/solution/templates.js`：
  - 74 处直接 `e.logHas*` 引用全部替换为 `getFact(e, "logHas*", false)`；
  - `session_lock` 分支继续使用 `getFact`（`sessionLock*` 事实）；
  - 模板源码剩余直接读取旧字段：**0**。
- `src/components/errorSearch/solution/extractor.js`：
  - 删除 session.lock 字段写入、`logHas*` 块写入、`logHasInvalidMixin` 三处写入；
  - extractor 旧扁平事实写入：**0**；
  - 末尾仅生成 `e.factInterface`。
- 测试消费者：
  - `solutions.test.js` 的旧字段断言迁移为 `getFact` 事实断言；
  - `solutions.generic.test.js` 移除手写旧字段 `logHasUnsatisfiedLinkError: false`；
  - `factInterface.test.js` 增加静态源码检查与旧字段全部不存在断言。
- 兼容层保留情况：**不保留**。没有旧字段双写、没有 `getFact` legacy 回退、没有代理接口；旧字段只保留在迁移表/审计报告中作为历史记录，不在运行时读取。

## 4. 迁移前后输出对比与完整性审查

脚本：`scripts/model-experiments/compare-facts-migration.mjs`

- 语料：28 条（17 条 session 合成用例 + 3 条定向构造日志 + 8 条真实已知非 holdout bundle）
- 结果：`facts-migration-comparison.json` / `.md`
  - 模板 `solution` 输出差异：**0**
  - Facts 事实（key/value/sourceLine）差异：**0**
  - 缺失条目：**0**
- 真实日志完整性审查：`audit-d4-invariants.mjs` -> `d4-invariants-audit.json` / `.md`
  - 20 个非 holdout 真实 bundle：119 块、745 条事实、47 条关系、0 失败
  - 旧扁平字段残留：**0**
  - 模板剩余旧字段直接读取：**0**
  - extractor 剩余旧字段写入：**0**
  - sourceRaw/sourceLine 不一致：**0**；事实读取不一致：**0**

## 5. 修改文件

- `src/components/errorSearch/factInterface.js`：facts 改为从原文直接计算；删除 legacy fallback；导出 `FACT_KEYS`。
- `src/components/errorSearch/solution/extractor.js`：删除 26 个旧扁平事实字段的写入/双写。
- `src/components/errorSearch/solution/templates.js`：74 处旧扁平字段读取改为 `getFact`。
- `src/components/errorSearch/solutions.test.js`、`solutions.generic.test.js`：旧字段断言改为 Facts Schema 断言/移除旧字段测试输入。
- `src/components/errorSearch/factInterface.test.js`：更新为无旧字段、无 fallback、来源行与静态源码检查（7 项）。
- `scripts/model-experiments/compare-facts-migration.mjs`：迁移前后快照与对比（新增）。
- `scripts/model-experiments/audit-d4-invariants.mjs`：审查项更新为旧字段零残留检查。
- `scripts/model-experiments/results/d4/`：`facts-migration-pre-snapshot.json`、`facts-migration-comparison.json/md`、`d4-invariants-audit.json/md`、本报告。

未修改模型权重、特征维度、标签数、holdout 数据、Session/Block/Relation 设计或用户其他未提交修改。

## 6. 验证结果

- 新增/更新测试：`factInterface.test.js` 7 项通过（含静态禁止旧字段依赖测试）。
- 全仓 `yarn test`：26 个测试文件，**1430 项全部通过**。
- 全仓 `yarn lint`：0 错误，43 条既有警告均在未改动文件；本轮改动文件定向 ESLint 0 错误 0 警告。
- 未执行 `yarn build`、未 commit/push。

## 7. 遗留问题

- Facts Schema 迁移本身无遗留阻塞项：旧接口兼容机制已完全删除，模板无旧字段读取，extractor 无双写，迁移前后输出无差异。
- 其他 D4.2 范围（holdout 人工盲审仍 151 条 `pending_audit`，未伪造审核结果）不在本次 Facts Schema 迁移内，其状态仍以此前 D4_1 报告为准。

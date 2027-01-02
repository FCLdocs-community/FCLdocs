const suffix = (id) => String(id || '').split('/').pop();

/**
 * 搜索结果仲裁：状态与候选评分属于规则链，实体只补充结构化事实。
 *
 * 显式优先级：
 * 1. 页面候选：matchError 规则评分 > classifyLog 模型候选 > 无候选。
 * 2. 状态：调用方必须使用 matcher 的 outcome/launchState，本层不重判。
 * 3. 严重度：规则严重度优先；只有非失败状态且实体明确 warningOnly 时才降为 warning。
 * 4. 实体异常、归属、依赖、Fix 与约束原样交给方案层，不反向重排已有候选。
 */
export function arbitrateResults({ ruleResults = [], modelResults = [], entities = null, outcome, launchState } = {}) {
  const rules = ruleResults.map((r) => ({
    ...r.entry,
    id: suffix(r.entry.id),
    ruleId: r.entry.id,
    score: r.score,
    confidence: r.confidence,
    severity: r.severity || r.entry.severity || 'unknown',
    source: 'rule',
    fromRule: true,
    reasons: r.reasons || [],
  }));
  const seen = new Set(rules.map((r) => suffix(r.id)));
  const models = modelResults
    .filter((r) => r && !seen.has(suffix(r.id)))
    .map((r) => ({ ...r, source: 'model', fromRule: false }));

  let results = [...rules, ...models];
  const fallbackUsed = false;
  // 规则与模型对同一条日志给出不同根因时只记录冲突，不改变候选顺序：
  // 规则链掌握候选主权；模型 softmax 分数在真实日志上已证实会饱和，不能作为推翻规则的可靠性信号。
  // 双方候选页不一致时标记 needsConfirmation 并写明两条证据来源，保证结论可解释。
  const topRule = rules[0] || null;
  // 冲突判断必须使用模型原始首选；去重后的次选不能冒充模型首选。
  const topModel = modelResults.find((r) => r && r.id) || null;
  const ruleScore = topRule ? Number(topRule.score || 0) : 0;
  const modelScore = topModel ? Number(topModel.max ?? topModel.score ?? 0) : 0;
  const rootCauseConflict = Boolean(topRule && topModel && suffix(topRule.id) !== suffix(topModel.id));
  // 本层不读取实体页面标签、不重排、不新增实体候选。
  // 最终异常/归属/依赖/Fix/约束由 matcher 的显式结构化规则或方案层消费。
  if (entities?.warningOnly && launchState !== 'failed' && outcome !== 'crashed' && results[0]) {
    results = [{ ...results[0], severity: 'warning' }, ...results.slice(1)];
  }
  let conflicts = null;
  if (rootCauseConflict) {
    conflicts = {
      ruleId: suffix(topRule.id),
      modelId: suffix(topModel.id),
      ruleScore,
      modelScore,
      resolvedBy: rules.some((r) => results[0] && suffix(r.id) === suffix(results[0].id)) ? 'rule' : 'model',
    };
    if (results[0]) {
      results[0].needsConfirmation = true;
      results[0].reasons = [
        ...(results[0].reasons || []),
        `规则候选（${conflicts.ruleId}）与模型候选（${conflicts.modelId}）指向不同页面，建议核对日志原文确认`,
      ];
    }
  }
  return { results, top: results[0] || null, fallbackUsed, conflicts };
}

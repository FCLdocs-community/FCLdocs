const suffix = (id) => String(id || '').split('/').pop();
const MODEL_SCORE_KIND = 'uncalibrated-model-score';

/**
 * 搜索结果仲裁：状态与候选评分属于规则链，实体只补充结构化事实。
 *
 * 显式优先级：
 * 1. 页面候选：matchError 规则评分 > classifyLog 模型候选 > 无候选。
 * 2. 状态：调用方必须使用 matcher 的 outcome/launchState，本层不重判。
 * 3. 严重度：规则严重度优先；只有非失败状态且实体明确 warningOnly 时才降为 warning。
 * 4. 实体异常、归属、依赖、Fix 与约束原样交给方案层，不反向重排已有候选。
 *
 * D4.5 模型职责：
 * - 规则已有唯一、明确的根因时，模型只记录冲突，不参与覆盖；
 * - 规则有多个强度相近的候选时，模型可以辅助排序，但不伪装成概率结论；
 * - 规则证据不足时，模型候选标记为 provisional，不当作确定结论；
 * - 模型分数是未校准分数，冲突时保留双方来源。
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
    .map((r) => ({
      ...r,
      source: 'model',
      fromRule: false,
      calibrated: false,
      scoreKind: MODEL_SCORE_KIND,
    }));

  let results = [...rules, ...models];
  const fallbackUsed = false;
  const topModel = modelResults.find((r) => r && r.id) || null;
  const topRuleBeforeAssist = rules[0] || null;
  const topRuleScore = topRuleBeforeAssist ? Number(topRuleBeforeAssist.score || 0) : 0;
  const secondRule = rules[1] || null;
  const secondScore = secondRule ? Number(secondRule.score || 0) : 0;
  let modelAssist = null;

  // 只有多个规则候选强度接近时才允许模型辅助排序；规则候选分数本身不改。
  const topModelScore = Number(topModel?.max ?? topModel?.score ?? 0);
  // 未校准分数达到 0.85 时已明显饱和，不能越过规则链首选；冲突只记录、不重排。
  if (topRuleBeforeAssist && secondRule && topModel?.id && topModelScore < 0.85) {
    const tolerance = Math.max(20, Math.abs(topRuleScore) * 0.1);
    const closeRules = rules.filter((r) => Math.abs(topRuleScore - Number(r.score || 0)) <= tolerance);
    if (closeRules.length >= 2 && Math.abs(topRuleScore - secondScore) <= tolerance) {
      const modelMatch = closeRules.find((r) => suffix(r.id) === suffix(topModel.id));
      if (modelMatch && modelMatch !== topRuleBeforeAssist) {
        modelMatch.modelAssisted = true;
        modelMatch.reasons = [
          ...(modelMatch.reasons || []),
          `规则候选分数接近（${topRuleScore} / ${secondScore}），按模型首选辅助排序（模型分数未校准，仅供参考）`,
        ];
        results = [modelMatch, ...results.filter((r) => r !== modelMatch)];
        modelAssist = {
          applied: true,
          promotedId: suffix(modelMatch.id),
          previousTopId: suffix(topRuleBeforeAssist.id),
          ruleScore: topRuleScore,
          secondScore,
          modelId: suffix(topModel.id),
          note: '规则候选分数接近，模型仅辅助排序；模型分数未校准',
        };
      }
    }
  }

  const topRule = results.find((r) => r.source === 'rule') || null;
  const modelOnly = rules.length === 0 && models.length > 0;
  if (modelOnly) {
    results = results.map((r) => (r.source === 'model' ? {
      ...r,
      provisional: true,
      needsConfirmation: true,
      reasons: [
        ...(r.reasons || []),
        '规则证据不足，模型候选仅供参考（模型分数未校准）',
      ],
    } : r));
  }

  // 规则与模型对同一条日志给出不同根因时只记录冲突，不改变候选顺序：
  // 规则链掌握候选主权；模型 softmax 分数在真实日志上已证实会饱和，不能作为推翻规则的可靠性信号。
  // 双方候选页不一致时标记 needsConfirmation 并写明两条证据来源，保证结论可解释。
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
      ruleSource: 'rule',
      modelSource: 'model',
      modelScoreKind: MODEL_SCORE_KIND,
      modelScoreCalibrated: false,
      bothEvidencePreserved: true,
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
  const modelRole = modelOnly
    ? 'provisional-candidate'
    : rootCauseConflict
      ? 'conflict-record'
      : modelAssist?.applied
        ? 'ranking-assist'
        : rules.length
          ? 'not-needed'
          : 'none';
  return {
    results,
    top: results[0] || null,
    fallbackUsed,
    conflicts,
    modelAssist,
    modelOnly,
    modelRole,
    modelScoreKind: MODEL_SCORE_KIND,
  };
}

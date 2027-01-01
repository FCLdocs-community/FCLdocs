#!/usr/bin/env node
/**
 * 真实日志基准评估：用独立测试集评估生产模型（不修改任何生产文件）。
 *
 * 推理链路复用生产实现：
 * - model-only 视图：classifyLog（证据链 + 本地小模型标签概率）
 * - pipeline 视图：analyzeLog（规则 matchError + 模型 + 仲裁）
 * 两者分别报告，不混用；规则引擎结果只作对照，不当金标。
 *
 * 参考标签：full_index 的 21 类粗类别（关键词签名规则给出，属「弱参考」而非人工金标）。
 * 细粒度（154 标签）金标不存在，只有人工盲审样本（manual_audit.json）提供细粒度结论。
 *
 * 用法：
 *   node scripts/model-experiments/evaluate-log-classifier.mjs [--split test]
 *        [--per-cat 15] [--seed 20270102] [--tag baseline]
 *
 * 输出（results/<tag>/）：
 *   predictions.jsonl  每个样本的完整预测记录（可复查）
 *   eval.json          机器可读指标
 *   eval.md            人工审查报告
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FCLDOCS, MODEL_ROOT, makeRng, readBundle, bundleExists,
  LABEL_TO_CATEGORY, MAPPING_AMBIGUOUS, loadProduction, sha256File,
} from './lib/common.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

// ---- 参数 ----
const args = process.argv.slice(2);
const argOf = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const SPLIT = argOf('--split', 'test');
const PER_CAT = Number(argOf('--per-cat', '15'));
const SEED = Number(argOf('--seed', 20270102));
const TAG = argOf('--tag', 'baseline');
const MODEL_DIR = argOf('--model-dir', '');
const SAMPLE_FILE = argOf('--sample-file', '');
const RESULTS_DIR = path.join(here, 'results', TAG);

// ---- 数据 ----
const manifest = JSON.parse(fs.readFileSync(path.join(here, 'data/manifest.json'), 'utf8'));
const pool = manifest.samples.filter((s) => s.split === SPLIT);

// ---- 生产模型与规则索引 ----
const modelRoot = MODEL_DIR ? path.resolve(MODEL_DIR) : MODEL_ROOT;
const { model, meta, entries } = await loadProduction(modelRoot);
const { classifyLog } = await import(`${FCLDOCS}/src/components/errorSearch/localModel.js`);
const { analyzeLog } = await import(`${FCLDOCS}/src/components/errorSearch/searchPipeline.js`);

const weightsSha = sha256File(path.join(modelRoot, 'weights.bin'));
const metaSha = sha256File(path.join(modelRoot, 'meta.json'));

// ---- 分层抽样 / 冻结测试样本 ----
const skipped = []; // {id, reason}
let samplePlan = [];
let frozenSampleKey = '';
if (SAMPLE_FILE) {
  const frozenPath = path.resolve(here, SAMPLE_FILE);
  const frozen = JSON.parse(fs.readFileSync(frozenPath, 'utf8'));
  if (frozen.split !== SPLIT) throw new Error(`sample-file split=${frozen.split} 与 --split=${SPLIT} 不一致`);
  const poolById = new Map(pool.map((s) => [s.id, s]));
  const seen = new Set();
  for (const row of frozen.ids) {
    const id = typeof row === 'string' ? row : row.id;
    if (seen.has(id)) throw new Error(`sample-file 存在重复样本 ${id}`);
    seen.add(id);
    const s = poolById.get(id);
    if (!s) throw new Error(`sample-file 样本 ${id} 不在 ${SPLIT} split 中`);
    if (!bundleExists(s.id)) { skipped.push({ id: s.id, reason: 'bundle_not_readable_on_hdd' }); continue; }
    samplePlan.push(s);
  }
  frozenSampleKey = sha256File(frozenPath);
} else {
  const rng = makeRng(SEED);
  const byCat = new Map();
  for (const s of pool) {
    if (!byCat.has(s.category)) byCat.set(s.category, []);
    byCat.get(s.category).push(s);
  }
  for (const list of byCat.values()) {
    const shuffled = list.slice();
    for (let i = shuffled.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    let taken = 0;
    for (const s of shuffled) {
      if (taken >= PER_CAT) break;
      if (!bundleExists(s.id)) { skipped.push({ id: s.id, reason: 'bundle_not_readable_on_hdd' }); continue; }
      samplePlan.push(s);
      taken += 1;
    }
  }
}
const sampledDistribution = {};
for (const s of samplePlan) sampledDistribution[s.category] = (sampledDistribution[s.category] || 0) + 1;

// ---- 工具 ----
const norm = (t) => String(t || '').replace(/\s+/g, ' ').trim().toLowerCase();

/** 证据字符串是否能在原文中找到（允许类名 . / 互换与空白差异）。 */
function evidenceSupported(claim, rawLower) {
  const c = norm(claim).replace(/…$/g, '');
  if (!c || c.length < 6) return true;
  if (rawLower.includes(c)) return true;
  if (c.includes('.') && rawLower.includes(c.replace(/\./g, '/'))) return true;
  return false;
}

/** 判断模组归属是否有原文支持：modId 必须在日志原文出现。 */
function modAttributionSupported(modId, rawLower) {
  const m = String(modId || '').trim();
  if (!m) return true;
  return rawLower.includes(m.toLowerCase());
}

// ---- 评估主循环 ----
const predictions = [];
let done = 0;
for (const s of samplePlan) {
  let raw;
  try {
    raw = readBundle(s.id);
  } catch (e) {
    skipped.push({ id: s.id, reason: 'read_failed', detail: String(e.message || e) });
    continue;
  }
  if (!raw.trim()) {
    skipped.push({ id: s.id, reason: 'empty_log' });
    continue;
  }
  const rawLower = norm(raw);

  // (a) model-only：证据链 + 本地小模型
  let m;
  try {
    m = classifyLog(model, raw, { limit: 100 });
  } catch (e) {
    skipped.push({ id: s.id, reason: 'classify_failed', detail: String(e.message || e) });
    continue;
  }
  const modelTop3 = (m.results || []).slice(0, 3).map((r) => ({ id: r.id, score: r.max, prob: r.prob ?? null }));

  // (b) pipeline：规则 + 模型 + 仲裁
  let p;
  try {
    p = analyzeLog(model, raw, entries);
  } catch (e) {
    skipped.push({ id: s.id, reason: 'pipeline_failed', detail: String(e.message || e) });
    continue;
  }

  // 忠实度检查（对 pipeline 输出）
  const evidence = Array.isArray(p.solution?.evidence) ? p.solution.evidence : [];
  const unsupportedEvidence = evidence.filter((e) => !evidenceSupported(e, rawLower));
  const solutionText = JSON.stringify(p.solution || {});
  const modClaims = [...solutionText.matchAll(/"mod(?:Id|Name)"\s*:\s*"([^"]+)"/g)].map((x) => x[1])
    .concat(typeof p.entities?.modId === 'string' ? [p.entities.modId] : []);
  const unsupportedModClaims = [...new Set(modClaims.filter((x) => x && !modAttributionSupported(x, rawLower)))];
  const rootTraceable = !p.rootCause?.raw || rawLower.includes(norm(p.rootCause.raw));

  predictions.push({
    id: s.id,
    category: s.category,
    mc: s.mc, java: s.java, loader: s.loader,
    modelTop3,
    modelTop: modelTop3[0]?.id || null,
    modelScore: modelTop3[0]?.score ?? null,
    pipelineTop: p.top ? p.top.id : null,
    pipelineTopSource: p.top?.source || null,
    pipelineNeedsConfirmation: Boolean(p.top?.needsConfirmation),
    entitiesType: p.entities?.type || null,
    modId: p.entities?.modId || null,
    outcome: p.outcome, launchState: p.launchState,
    rootCauseLineNo: p.rootCause?.lineNo ?? null,
    rootTraceable,
    unsupportedEvidence,
    unsupportedModClaims,
    solutionFault: String(p.solution?.fault || '').slice(0, 200),
    solutionEvidenceSample: evidence.slice(0, 5),
    chainCandidates: m.candidates ?? null,
    scoredNodes: m.scoredNodes ?? null,
  });
  done += 1;
  if (done % 40 === 0) console.error(`[eval] ${done}/${samplePlan.length}`);
}

// ---- 指标计算 ----
const UNKNOWN_CAT = '其他/未知';
const evaluated = predictions.filter((p) => p.category !== UNKNOWN_CAT);
const coarseOfLabel = (label) => (label ? LABEL_TO_CATEGORY[label] || null : null);

function topkAccuracy(rows, key, k) {
  let hit = 0;
  for (const p of rows) {
    const ref = p.category;
    const preds = k === 1 ? [p[key]] : (p.modelTop3 || []).map((x) => x.id);
    const cats = preds.map(coarseOfLabel).filter(Boolean);
    if (cats.includes(ref)) hit += 1;
  }
  return rows.length ? hit / rows.length : 0;
}

function prf(rows, key) {
  const cats = [...new Set(rows.map((p) => p.category))].sort();
  const perCat = {};
  const tp = {}; const fp = {}; const fn = {};
  for (const c of cats) { tp[c] = 0; fp[c] = 0; fn[c] = 0; }
  for (const p of rows) {
    const pred = coarseOfLabel(p[key]);
    const ref = p.category;
    if (pred === ref) tp[ref] += 1;
    else {
      if (pred) fp[pred] += 1;
      fn[ref] += 1;
    }
  }
  let macroP = 0; let macroR = 0; let macroF1 = 0; let valid = 0;
  let wF1Num = 0; let total = 0;
  for (const c of cats) {
    const support = rows.filter((p) => p.category === c).length;
    const prec = tp[c] + fp[c] ? tp[c] / (tp[c] + fp[c]) : 0;
    const rec = tp[c] + fn[c] ? tp[c] / (tp[c] + fn[c]) : 0;
    const f1 = prec + rec ? (2 * prec * rec) / (prec + rec) : 0;
    perCat[c] = { support, tp: tp[c], fp: fp[c], fn: fn[c], precision: prec, recall: rec, f1 };
    if (tp[c] + fn[c] > 0) { macroP += prec; macroR += rec; macroF1 += f1; valid += 1; }
    wF1Num += f1 * support;
    total += support;
  }
  return {
    macroPrecision: valid ? macroP / valid : 0,
    macroRecall: valid ? macroR / valid : 0,
    macroF1: valid ? macroF1 / valid : 0,
    weightedF1: total ? wF1Num / total : 0,
    perCategory: perCat,
  };
}

function confusion(rows, key) {
  const m = {};
  for (const p of rows) {
    const pred = coarseOfLabel(p[key]) || '(none)';
    const ref = p.category;
    const k = `${ref} -> ${pred}`;
    m[k] = (m[k] || 0) + 1;
  }
  return Object.fromEntries(Object.entries(m).sort((a, b) => b[1] - a[1]));
}

const modelEvaluated = evaluated.filter((p) => p.modelTop);
const pipelineEvaluated = evaluated.filter((p) => p.pipelineTop);

const metrics = {
  meta: {
    generatedAt: new Date().toISOString(),
    seed: SEED, split: SPLIT, perCat: PER_CAT, tag: TAG,
    modelSha256: weightsSha,
    modelMetaSha256: metaSha,
    modelDir: path.relative(FCLDOCS, modelRoot) || '.',
    modelDim: meta.dim, modelLabels: meta.labels.length, modelArchitecture: meta.architecture,
    datasetManifestSeed: manifest.seed,
    sampleFile: SAMPLE_FILE || null,
    sampleFileSha256: frozenSampleKey || null,
    sampled: samplePlan.length,
    sampledDistribution,
    classified: predictions.length,
    skipped,
    labelMappingNote: '参考标签为 21 类粗类别（规则签名）；模型标签经 LABEL_TO_CATEGORY 对齐。两侧均为规则体系产物，指标名为「与弱参考一致率」，不是人工金标准确率。',
    mappingAmbiguous: MAPPING_AMBIGUOUS,
    unknownCategoryPolicy: `参考类别「${UNKNOWN_CAT}」不计入一致率，只进入未知检出统计`,
  },
  modelOnly: {
    n: modelEvaluated.length,
    top1: topkAccuracy(modelEvaluated, 'modelTop', 1),
    top3: topkAccuracy(modelEvaluated, 'modelTop', 3),
    ...prf(modelEvaluated, 'modelTop'),
    confusion: confusion(modelEvaluated, 'modelTop'),
  },
  pipeline: {
    n: pipelineEvaluated.length,
    top1: topkAccuracy(pipelineEvaluated, 'pipelineTop', 1),
    top3: null, // pipeline 未保留 top3 页面列表
    ...prf(pipelineEvaluated, 'pipelineTop'),
    confusion: confusion(pipelineEvaluated, 'pipelineTop'),
  },
  confidenceBuckets: [],
  highConfidenceErrors: [],
  lowConfidenceCorrect: [],
  unknownDetection: null,
  falseAttribution: null,
  faithfulness: null,
};

// 置信度分组（用 model-only 分数，避免规则仲裁干扰）
{
  const rows = evaluated.filter((p) => p.modelScore != null);
  const buckets = [
    [0.0, 0.5], [0.5, 0.7], [0.7, 0.85], [0.85, 0.95], [0.95, 1.001],
  ];
  metrics.confidenceBuckets = buckets.map(([lo, hi]) => {
    const inBucket = rows.filter((p) => p.modelScore >= lo && p.modelScore < hi);
    const correct = inBucket.filter((p) => coarseOfLabel(p.modelTop) === p.category);
    return {
      range: `${lo.toFixed(2)}-${Math.min(hi, 1).toFixed(2)}`,
      n: inBucket.length,
      correct: correct.length,
      accuracy: inBucket.length ? correct.length / inBucket.length : null,
    };
  });
  metrics.highConfidenceErrors = rows
    .filter((p) => p.modelScore >= 0.85 && coarseOfLabel(p.modelTop) !== p.category)
    .map((p) => ({ id: p.id, ref: p.category, pred: p.modelTop, score: p.modelScore, modelTop3: p.modelTop3 }));
  metrics.lowConfidenceCorrect = rows
    .filter((p) => p.modelScore < 0.5 && coarseOfLabel(p.modelTop) === p.category)
    .map((p) => ({ id: p.id, ref: p.category, pred: p.modelTop, score: p.modelScore }));
}
// 未知检出与错误归因
{
  const unknownRows = predictions.filter((p) => p.category === UNKNOWN_CAT);
  const asserted = unknownRows.filter((p) => p.pipelineTop && !p.pipelineNeedsConfirmation);
  metrics.unknownDetection = {
    unknownSamples: unknownRows.length,
    pipelineAssertedPage: asserted.length,
    pipelineAbstained: unknownRows.length - asserted.length,
    modelTop1Any: unknownRows.filter((p) => p.modelTop).length,
    note: '对「其他/未知」日志，规则引擎主动不给候选视为弃权；模型 softmax 几乎总有 top-1，只统计其分数分布',
    unknownModelScore: unknownRows.map((p) => p.modelScore).sort((a, b) => a - b)
      .slice(0, 5).concat(unknownRows.map((p) => p.modelScore).sort((a, b) => a - b).slice(-5)),
  };
  const knownRows = evaluated.filter((p) => p.pipelineTop);
  const modelKnown = evaluated.filter((p) => p.modelTop);
  const pipelineWrong = knownRows.filter((p) => coarseOfLabel(p.pipelineTop) !== p.category).length;
  const modelWrong = modelKnown.filter((p) => coarseOfLabel(p.modelTop) !== p.category).length;
  metrics.falseAttribution = {
    n: knownRows.length,
    wrongTop: pipelineWrong,
    wrongTopRate: knownRows.length ? pipelineWrong / knownRows.length : 0,
    modelWrongTop: modelWrong,
    modelWrongTopRate: modelKnown.length ? modelWrong / modelKnown.length : 0,
    highConfWrongModel: metrics.highConfidenceErrors.length,
    unsupportedModClaimSamples: predictions.filter((p) => p.unsupportedModClaims.length).length,
  };
}
// 忠实度
{
  const rows = predictions;
  const withRoot = rows.filter((p) => p.rootCauseLineNo != null);
  metrics.faithfulness = {
    n: rows.length,
    rootTraceable: withRoot.filter((p) => p.rootTraceable).length,
    rootUntraceable: withRoot.filter((p) => !p.rootTraceable).map((p) => ({ id: p.id, lineNo: p.rootCauseLineNo })),
    samplesWithUnsupportedEvidence: rows.filter((p) => p.unsupportedEvidence.length).length,
    unsupportedEvidenceCases: rows.filter((p) => p.unsupportedEvidence.length)
      .slice(0, 20).map((p) => ({ id: p.id, claims: p.unsupportedEvidence })),
    samplesWithUnsupportedModClaims: rows.filter((p) => p.unsupportedModClaims.length).length,
    unsupportedModCases: rows.filter((p) => p.unsupportedModClaims.length)
      .slice(0, 20).map((p) => ({ id: p.id, modClaims: p.unsupportedModClaims })),
  };
}

// ---- 输出 ----
fs.mkdirSync(RESULTS_DIR, { recursive: true });
fs.writeFileSync(path.join(RESULTS_DIR, 'predictions.jsonl'),
  predictions.map((p) => JSON.stringify(p)).join('\n') + '\n');
fs.writeFileSync(path.join(RESULTS_DIR, 'eval.json'), JSON.stringify(metrics, null, 1) + '\n');

// ---- Markdown 报告 ----
const pct = (x) => (x == null ? '-' : `${(x * 100).toFixed(1)}%`);
const md = [];
md.push(`# 真实日志基准评估（${TAG}）`, '');
md.push(`- 生成时间：${metrics.meta.generatedAt}`);
md.push(`- 模型：architecture=${meta.architecture} dim=${meta.dim} labels=${meta.labels.length} sha256=${weightsSha.slice(0, 16)}…`);
md.push(`- 模型目录：${metrics.meta.modelDir}，meta sha256=${metaSha.slice(0, 16)}…`);
md.push(`- 数据：split=${SPLIT} ${SAMPLE_FILE ? `冻结样本 ${SAMPLE_FILE}` : `每类抽样 ≤${PER_CAT}（种子 ${SEED}）`}，分类 ${predictions.length}/${samplePlan.length}，跳过 ${skipped.length}`);
md.push(`- 参考标签：21 类粗类别（弱参考，非人工金标）；${UNKNOWN_CAT} 不计入一致率`, '');
md.push('## 一致率（粗类别对齐）', '');
md.push('| 视图 | n | Top-1 | Top-3 | Macro-P | Macro-R | Macro-F1 | Weighted-F1 |');
md.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
md.push(`| model-only | ${metrics.modelOnly.n} | ${pct(metrics.modelOnly.top1)} | ${pct(metrics.modelOnly.top3)} | ${pct(metrics.modelOnly.macroPrecision)} | ${pct(metrics.modelOnly.macroRecall)} | ${pct(metrics.modelOnly.macroF1)} | ${pct(metrics.modelOnly.weightedF1)} |`);
md.push(`| pipeline | ${metrics.pipeline.n} | ${pct(metrics.pipeline.top1)} | - | ${pct(metrics.pipeline.macroPrecision)} | ${pct(metrics.pipeline.macroRecall)} | ${pct(metrics.pipeline.macroF1)} | ${pct(metrics.pipeline.weightedF1)} |`);
md.push('', '## 置信度分组（model-only）', '');
md.push('| 分数区间 | n | 正确 | 一致率 |');
md.push('| --- | --- | --- | --- |');
for (const b of metrics.confidenceBuckets) md.push(`| ${b.range} | ${b.n} | ${b.correct} | ${pct(b.accuracy)} |`);
md.push('', `## 高置信错误（model score ≥ 0.85 且粗类不一致）：${metrics.highConfidenceErrors.length} 条`, '');
for (const e of metrics.highConfidenceErrors.slice(0, 15)) {
  md.push(`- ${e.id} 参考=${e.ref} 预测=${e.pred} score=${e.score?.toFixed(3)} top3=${e.modelTop3.map((x) => x.id).join('/')}`);
}
md.push('', `## 错误归因：pipeline 粗类错误 ${metrics.falseAttribution.wrongTop}/${metrics.falseAttribution.n}；model-only 粗类错误 ${metrics.falseAttribution.modelWrongTop}/${metrics.modelOnly.n}；无原文支持模组归属 ${metrics.falseAttribution.unsupportedModClaimSamples}`, '');
md.push('', `## 未知检出：未知样本 ${metrics.unknownDetection.unknownSamples}，pipeline 弃权 ${metrics.unknownDetection.pipelineAbstained}，pipeline 断言页面 ${metrics.unknownDetection.pipelineAssertedPage}`, '');
md.push('', `## 忠实度：root 可回溯 ${metrics.faithfulness.rootTraceable}/${metrics.faithfulness.n}；证据不支持 ${metrics.faithfulness.samplesWithUnsupportedEvidence}；模组归属无原文支持 ${metrics.faithfulness.samplesWithUnsupportedModClaims}`, '');
md.push('## pipeline 混淆（Top-15）', '');
for (const [k, v] of Object.entries(metrics.pipeline.confusion).slice(0, 15)) md.push(`- ${k}: ${v}`);
md.push('', '## model-only 混淆（Top-15）', '');
for (const [k, v] of Object.entries(metrics.modelOnly.confusion).slice(0, 15)) md.push(`- ${k}: ${v}`);
fs.writeFileSync(path.join(RESULTS_DIR, 'eval.md'), md.join('\n') + '\n');

console.log(`done: classified=${predictions.length} skipped=${skipped.length}`);
console.log(`model-only top1=${pct(metrics.modelOnly.top1)} top3=${pct(metrics.modelOnly.top3)} | pipeline top1=${pct(metrics.pipeline.top1)}`);

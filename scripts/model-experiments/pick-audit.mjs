#!/usr/bin/env node
/**
 * 人工盲审抽样：从基准预测里按类别分层 + 高置信错误补抽，生成审查模板。
 * 审查由人工逐条阅读 bundle 原文完成，产出 manual_audit.json（细粒度金标）。
 *
 * 用法：node scripts/model-experiments/pick-audit.mjs --pred results/baseline/predictions.jsonl --per-cat 3 --extra 10 --seed 20270102
 * 输出：results/audit/audit_template.jsonl（待填字段：verdict/auditLabel/notes）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRng, LABEL_TO_CATEGORY } from './lib/common.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const argOf = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const PRED = path.resolve(here, argOf('--pred', 'results/baseline/predictions.jsonl'));
const PER_CAT = Number(argOf('--per-cat', '3'));
const EXTRA = Number(argOf('--extra', '10'));
const SEED = Number(argOf('--seed', 20270102));

const predictions = fs.readFileSync(PRED, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const rng = makeRng(SEED);
const picked = new Set();
const out = [];

const byCat = new Map();
for (const p of predictions) {
  if (!byCat.has(p.category)) byCat.set(p.category, []);
  byCat.get(p.category).push(p);
}
// 每类分层抽样
for (const [cat, list] of byCat) {
  const shuffled = list.slice();
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  for (const p of shuffled.slice(0, PER_CAT)) {
    if (picked.has(p.id)) continue;
    picked.add(p.id);
    out.push({ id: p.id, refCategory: cat, pick: 'stratified' });
  }
}
// 高置信错误补抽（人工审查最有价值）：分数高且与粗参考类不一致
const highConfErrors = predictions
  .filter((p) => {
    if (p.modelScore == null || p.modelScore < 0.85 || p.category === '其他/未知') return false;
    const coarse = LABEL_TO_CATEGORY[p.modelTop];
    return coarse && coarse !== p.category;
  })
  .sort((a, b) => b.modelScore - a.modelScore);
for (const p of highConfErrors.slice(0, EXTRA)) {
  if (picked.has(p.id)) continue;
  picked.add(p.id);
  out.push({ id: p.id, refCategory: p.category, pick: 'high_confidence_error', modelTop: p.modelTop, modelScore: p.modelScore });
}
// 低置信正确补抽
const lowConfCorrect = predictions
  .filter((p) => p.modelScore != null && p.modelScore < 0.5 && p.category !== '其他/未知')
  .sort((a, b) => a.modelScore - b.modelScore);
for (const p of lowConfCorrect.slice(0, Math.floor(EXTRA / 2))) {
  if (picked.has(p.id)) continue;
  picked.add(p.id);
  out.push({ id: p.id, refCategory: p.category, pick: 'low_confidence_correct', modelTop: p.modelTop, modelScore: p.modelScore });
}

const dir = path.join(here, 'results/audit');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'audit_template.jsonl'),
  out.map((o) => JSON.stringify({ ...o, // 待人工填写
    verdict: null,            // correct_coarse | wrong_coarse | unclear
    auditFineLabel: null,     // 人工判定的 154 标签细粒度结论（不确定则 null）
    faithfulness: null,       // faithful | unfaithful_evidence | unfaithful_mod | unfaithful_root | mixed
    errorKind: null,          // classification_error | insufficient_evidence | false_attribution | secondary_as_primary | none
    notes: '',
  })).join('\n') + '\n');
console.log(`audit template: ${out.length} samples -> results/audit/audit_template.jsonl`);

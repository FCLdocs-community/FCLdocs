#!/usr/bin/env node
/**
 * 实验 B：输入级特征消融。
 *
 * 模型特征是整行文本的字符 3-5 gram 哈希，无法在向量层面拆分「异常类/模组名/版本」等
 * 语义特征族；因此消融在输入层进行——按规则遮蔽日志中的特定信息区后重新推理，
 * 观察粗类别一致率相对基准的变化，定位模型实际依赖的信息源。
 *
 * 消融遮罩（可组合）：
 *   mod      去模组清单/模组归属行（Found mod file / Mod ID / Suspected Mods / -- MOD / mods.toml）
 *   version  去版本行（Loading Minecraft X with Y / Minecraft Version / Java Version / Launcher）
 *   stack    去栈帧行（^\s*at ...）与 Caused by 行
 *   mixin    去 mixin 相关行
 *   thread   去线程前缀 [thread/LEVEL]:
 *   keeperr  反向消融：只保留错误语义行（模拟 condenseLog 的极端压缩）
 *
 * 用法：node scripts/model-experiments/ablate-features.mjs --tag baseline --pred results/baseline/predictions.jsonl
 * 输出：results/ablation/ablation.json + ablation.md
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FCLDOCS, readBundle, LABEL_TO_CATEGORY, loadProduction } from './lib/common.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const argOf = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const PRED = path.resolve(here, argOf('--pred', 'results/baseline/predictions.jsonl'));
const TAG = argOf('--tag', 'ablation');
const SEED = Number(argOf('--seed', 20270102));
const OUT_DIR = path.join(here, 'results', TAG);

const predictions = fs.readFileSync(PRED, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const { model } = await loadProduction();
const { classifyLog } = await import(`${FCLDOCS}/src/components/errorSearch/localModel.js`);

// ---- 遮罩实现 ----
const RE = {
  modLine: /Found mod file|"?\w[\w.-]*\.jar"?|Mod ID:|Suspected Mods|mods\.toml|-- MOD |File mods[\\/]|mod list|provides the mod/i,
  versionLine: /Loading Minecraft\s+[\w.]+\s+with|Minecraft Version:|Java Version:|java version "|Launcher (?:name|version):|FCL Version Code|ModLauncher/i,
  stackLine: /^\s*at\s+|^Caused by:/i,
  mixinLine: /mixin/i,
  threadPrefix: /^\[[^\]]*\]\s*(?:\[[^\]]*\]\s*)?/,
};
function applyMask(text, mask) {
  const lines = String(text || '').split(/\r?\n/);
  let out;
  switch (mask) {
    case 'baseline':
      out = lines;
      break;
    case 'mod':
      out = lines.filter((l) => !RE.modLine.test(l));
      break;
    case 'version':
      out = lines.filter((l) => !RE.versionLine.test(l));
      break;
    case 'stack':
      out = lines.filter((l) => !RE.stackLine.test(l));
      break;
    case 'mixin':
      out = lines.filter((l) => !RE.mixinLine.test(l));
      break;
    case 'thread':
      out = lines.map((l) => l.replace(RE.threadPrefix, ''));
      break;
    case 'keeperr':
      out = lines.filter((l) => /exception|error|failed|caused by|crash|fatal|exit|missing|unsupported|incompatible|unable|not found/i.test(l));
      break;
    default:
      throw new Error(`unknown mask: ${mask}`);
  }
  return out.join('\n');
}

const MASKS = ['baseline', 'mod', 'version', 'stack', 'mixin', 'thread', 'keeperr'];
const rows = [];
const predictionsJsonl = [];
let done = 0;
for (const p of predictions) {
  if (!p.modelTop3 || p.category === '其他/未知') continue;
  let raw;
  try {
    raw = readBundle(p.id);
  } catch {
    rows.push({ id: p.id, category: p.category, excluded: 'read_failed' });
    continue;
  }
  if (!raw.trim()) continue;
  const record = { id: p.id, category: p.category, baselineTop: p.modelTop };
  const preds = {};
  for (const mask of MASKS) {
    const text = applyMask(raw, mask);
    let top = null;
    let score = null;
    try {
      const r = classifyLog(model, text, { limit: 100 });
      top = r.results?.[0]?.id || null;
      score = r.results?.[0]?.max ?? null;
    } catch {
      top = null;
    }
    preds[mask] = { top, score, coarse: top ? LABEL_TO_CATEGORY[top] || null : null };
  }
  record.predictions = preds;
  rows.push(record);
  predictionsJsonl.push(record);
  done += 1;
  if (done % 40 === 0) console.error(`[ablate] ${done}/${predictions.length}`);
}

// ---- 汇总 ----
const evalRows = rows.filter((r) => r.predictions);
const summary = {};
for (const mask of MASKS) {
  const rowsWith = evalRows.filter((r) => r.predictions[mask]);
  const hit = rowsWith.filter((r) => r.predictions[mask].coarse === r.category).length;
  const perCat = {};
  for (const r of rowsWith) {
    const c = r.category;
    perCat[c] = perCat[c] || { n: 0, hit: 0 };
    perCat[c].n += 1;
    if (r.predictions[mask].coarse === c) perCat[c].hit += 1;
  }
  // 遮罩后有多少样本的 top1 标签发生了改变（稳定性）
  const changed = rowsWith.filter((r) => r.predictions[mask].top !== r.predictions.baseline.top).length;
  summary[mask] = {
    n: rowsWith.length,
    coarseTop1: rowsWith.length ? hit / rowsWith.length : null,
    changedVsBaseline: rowsWith.length ? changed / rowsWith.length : null,
    perCategory: Object.fromEntries(Object.entries(perCat).map(([c, v]) => [c, { ...v, top1: v.hit / v.n }])),
  };
}
const result = {
  generatedAt: new Date().toISOString(),
  seed: SEED,
  sourcePredictions: PRED,
  note: '输入级消融：遮蔽特定信息区后用生产 featurize/classifyLine 重新推理。一致率为粗类别对齐（弱参考标签）。',
  masks: summary,
  records: predictionsJsonl,
};
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, 'ablation.json'), JSON.stringify(result, null, 1) + '\n');

const pct = (x) => (x == null ? '-' : `${(x * 100).toFixed(1)}%`);
const md = ['# 实验 B：输入级特征消融', '', `- 样本：${evalRows.length}（来自 ${PRED} 的 model 评估样本，种子 ${SEED}）`, '', '| 遮罩 | n | 粗类 Top-1 | 相对 baseline | top1 标签改变率 |', '| --- | --- | --- | --- | --- |'];
const base = summary.baseline.coarseTop1;
for (const mask of MASKS) {
  const s = summary[mask];
  md.push(`| ${mask} | ${s.n} | ${pct(s.coarseTop1)} | ${base != null && s.coarseTop1 != null ? (s.coarseTop1 - base >= 0 ? '+' : '') + ((s.coarseTop1 - base) * 100).toFixed(1) + 'pp' : '-'} | ${pct(s.changedVsBaseline)} |`);
}
md.push('', '## 各类别对遮罩的敏感度（Top-1 变化最大的类别×遮罩）', '');
{
  const deltas = [];
  for (const mask of MASKS.filter((m) => m !== 'baseline')) {
    for (const [c, v] of Object.entries(summary[mask].perCategory)) {
      const b = summary.baseline.perCategory[c];
      if (!b || b.n < 8) continue;
      deltas.push({ mask, cat: c, delta: v.top1 - b.top1, n: v.n });
    }
  }
  deltas.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  for (const d of deltas.slice(0, 20)) {
    md.push(`- ${d.mask} × ${d.cat}: ${(d.delta * 100).toFixed(1)}pp（n=${d.n}）`);
  }
}
fs.writeFileSync(path.join(OUT_DIR, 'ablation.md'), md.join('\n') + '\n');
console.log(`ablation done: rows=${evalRows.length}`);
console.log(MASKS.map((m) => `${m}=${pct(summary[m].coarseTop1)}`).join(' | '));

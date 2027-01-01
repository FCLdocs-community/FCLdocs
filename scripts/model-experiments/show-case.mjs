#!/usr/bin/env node
/**
 * 审查单个 bundle 的判定素材：参考类别、模型/规则判断、根因与上下文、候选证据行。
 * 用法：node scripts/model-experiments/show-case.mjs <bundleId> [contextLines=3]
 * 输出到 stdout，供人工判读；只读取该 bundle 自身文件。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FCLDOCS, readBundle, loadProduction } from './lib/common.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const bundles = process.argv.slice(2);
const ctx = 3;
if (!bundles.length) {
  console.error('usage: show-case.mjs <bundleId...>');
  process.exit(1);
}

const { model, entries } = await loadProduction();
const { classifyLog } = await import(`${FCLDOCS}/src/components/errorSearch/localModel.js`);
const { analyzeLog } = await import(`${FCLDOCS}/src/components/errorSearch/searchPipeline.js`);

const manifest = JSON.parse(fs.readFileSync(path.join(here, 'data/manifest.json'), 'utf8'));
const predsPath = path.join(here, 'results/baseline/predictions.jsonl');
const predsById = fs.existsSync(predsPath)
  ? new Map(fs.readFileSync(predsPath, 'utf8').split('\n').filter(Boolean).map((l) => { const o = JSON.parse(l); return [o.id, o]; }))
  : new Map();
void predsById;

for (const bundle of bundles) {
const raw = readBundle(bundle);
const rawLower = raw.replace(/\s+/g, ' ').toLowerCase();
const sample = manifest.samples.find((s) => s.id === bundle) || {};
const m = classifyLog(model, raw, { limit: 100 });
const p = analyzeLog(model, raw, entries);

console.log(`=== ${bundle} ===`);
console.log(`ref: ${sample.category} | mc=${sample.mc} java=${sample.java} loader=${sample.loader} bytes=${sample.bytes}`);
console.log(`refExample: ${sample.example?.slice(0, 160)}`);
console.log(`model top3: ${(m.results || []).slice(0, 3).map((r) => `${r.id}(${(r.max ?? 0).toFixed(3)})`).join('  ')}`);
console.log(`pipeline top: ${p.top ? `${p.top.id} [${p.top.source}] conf=${p.top.confidence ?? '?'}` : '(none)'} | needsConfirm=${Boolean(p.top?.needsConfirmation)}`);
console.log(`entities: type=${p.entities?.type} modId=${p.entities?.modId || '-'} outcome=${p.outcome} launchState=${p.launchState}`);
console.log(`rootCause L${p.rootCause?.lineNo}: ${String(p.rootCause?.raw || '').slice(0, 200)}`);
console.log(`fault: ${String(p.solution?.fault || '').slice(0, 220)}`);
const evidArr = Array.isArray(p.solution?.evidence) ? p.solution.evidence : String(p.solution?.evidence || '').split(/；|;/);
console.log(`evidence: ${evidArr.slice(0, 4).map((e) => String(e).slice(0, 90)).join(' || ')}`);
console.log('--- 关键证据节点（原文行号: 内容） ---');
const lines = raw.split(/\r?\n/);
for (const n of (m.evidenceNodes || []).slice(0, 14)) {
  const supported = rawLower.includes(String(n.raw || '').replace(/\s+/g, ' ').trim().toLowerCase());
  console.log(`L${n.lineNo} [${n.kind}/${n.severity}${supported ? '' : '/无原文!'}] ${String(n.raw).slice(0, 180)}`);
}
console.log('--- 根因上下文 ---');
if (p.rootCause?.lineNo) {
  const from = Math.max(0, p.rootCause.lineNo - ctx - 1);
  for (let i = from; i < Math.min(lines.length, p.rootCause.lineNo + ctx); i += 1) {
    console.log(`${i + 1 === p.rootCause.lineNo ? '>' : ' '}${i + 1}: ${lines[i].slice(0, 200)}`);
  }
}
console.log(`--- 原文总行数 ${lines.length}；需要更多上下文请直接读 /home/HDD/logshare/logshare-logs-20261212/${bundle}/`);
}

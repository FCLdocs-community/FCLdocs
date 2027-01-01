#!/usr/bin/env node
/**
 * 动态实体提取核查（版本三元组 + 模组归属）。
 * - extractScene 的 mc/java/loader 与 version_map.json 的独立提取结果对比
 *   （version_map 来自历史脚本对同一批日志的独立解析，仅作交叉参照，不保证为真值；
 *    两者不一致的样本逐条输出供人工复核）
 * - pipeline 的 modId 归属样本列出，供证据核查
 * 输出 results/entity-check/entity_check.json + .md
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOGCLASSIFY, FCLDOCS, readBundle } from './lib/common.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(here, 'results/entity-check');

const preds = fs.readFileSync(path.join(here, 'results/audit/predictions_audit.jsonl'), 'utf8')
  .trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const versionMap = JSON.parse(fs.readFileSync(path.join(LOGCLASSIFY, 'version_map.json'), 'utf8'));
const { extractScene } = await import(`${FCLDOCS}/src/components/errorSearch/evidenceChain.js`);

const rows = [];
for (const p of preds) {
  let raw;
  try { raw = readBundle(p.id); } catch { continue; }
  if (!raw.trim()) continue;
  const scene = extractScene(raw);
  const vm = versionMap[p.id] || {};
  const javaMajor = (v) => {
    const m = String(v || '').trim().match(/^(?:1\.)?(\d+)/);
    return m ? m[1] : '';
  };
  const cmp = (field, a, b) => {
    const na = a == null ? '' : String(a).trim();
    const nb = b == null ? '' : String(b).trim();
    if (!na && !nb) return 'both_missing';
    if (!na || !nb) return 'one_missing';
    if (na === nb) return 'match';
    // Java 版本只比较主版本：17.0.2 与 17 是格式粒度差异，不是提取错误。
    if (field === 'java' && javaMajor(na) && javaMajor(na) === javaMajor(nb)) return 'match';
    return 'mismatch';
  };
  rows.push({
    id: p.id,
    scene: { mc: scene.mcVersion || null, java: scene.javaVersion || null, loader: scene.loader || null, modCount: scene.modCount },
    versionMap: { mc: vm.mc || null, java: vm.java || null, loader: vm.loader || null },
    cmp: { mc: cmp('mc', scene.mcVersion, vm.mc), java: cmp('java', scene.javaVersion, vm.java), loader: cmp('loader', scene.loader, vm.loader) },
    modId: p.modId,
  });
}

const stat = (field) => {
  const m = { match: 0, mismatch: 0, one_missing: 0, both_missing: 0 };
  for (const r of rows) m[r.cmp[field]] += 1;
  return m;
};
const result = {
  generatedAt: new Date().toISOString(),
  note: 'version_map 由历史独立脚本解析，仅作交叉参照而非真值；Java 按主版本比较（17.0.2 与 17 视为一致）；mismatch 需人工复核，不能直接判 extractScene 错。',
  n: rows.length,
  mc: stat('mc'),
  java: stat('java'),
  loader: stat('loader'),
  mismatches: rows.filter((r) => Object.values(r.cmp).includes('mismatch')),
  modAttributions: rows.filter((r) => r.modId).map((r) => ({ id: r.id, modId: r.modId, category: r.category })),
};
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, 'entity_check.json'), JSON.stringify(result, null, 1) + '\n');

const md = ['# 动态实体提取核查', '', `- 样本：${rows.length}`, '',
  '| 字段 | 两边一致 | 一方缺失 | 两方都缺 | 不一致 |', '| --- | --- | --- | --- | --- |'];
for (const f of ['mc', 'java', 'loader']) {
  const s = result[f];
  md.push(`| ${f} | ${s.match} | ${s.one_missing} | ${s.both_missing} | ${s.mismatch} |`);
}
md.push('', '## 版本不一致样本（需人工复核）', '');
for (const r of result.mismatches.slice(0, 30)) {
  md.push(`- ${r.id}: scene(mc=${r.scene.mc},java=${r.scene.java},loader=${r.scene.loader}) vs version_map(mc=${r.versionMap.mc},java=${r.versionMap.java},loader=${r.versionMap.loader})`);
}
fs.writeFileSync(path.join(OUT_DIR, 'entity_check.md'), md.join('\n') + '\n');
console.log(`mc=${JSON.stringify(result.mc)} java=${JSON.stringify(result.java)} loader=${JSON.stringify(result.loader)} mismatches=${result.mismatches.length}`);

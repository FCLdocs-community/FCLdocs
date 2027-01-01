#!/usr/bin/env node
/**
 * 建立真实日志独立评估集（Training / Validation / Test 三层隔离划分）。
 *
 * 数据源（均为 SSD 索引文件，不遍历机械盘）：
 * - /home/xiaowei/logclassify/full_index.jsonl   bundle -> 粗参考类别 + 代表错误行
 * - /home/xiaowei/logclassify/bundles.jsonl      bundle -> server/duplicate/bytes 等元数据
 * - /home/xiaowei/logclassify/version_map.json   bundle -> mc/java/loader 版本
 * - /home/xiaowei/logclassify/dedup_summary.json 历史近重复聚类（全文相似度，threshold 0.9）
 *
 * 泄漏防护：
 * 1. 近重复键 A：代表错误行归一化（去时间戳/UUID/数字/路径/线程前缀）后的哈希。
 * 2. 近重复键 B：dedup_summary.top_clusters 的全文相似度聚类成员关系。
 * 3. 两种键用并查集取连通分量，同一分量的 bundle 整组进入同一个 split。
 * 4. 固定种子（xorshift32）；巨型分量按样本量贪心配平 60/20/20，过程可复现。
 *
 * 输出：
 * - scripts/model-experiments/data/manifest.json   机器可读划分与统计
 * - scripts/model-experiments/data/manifest.md     人工审查摘要
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { LOGCLASSIFY, makeRng, readJsonl } from './lib/common.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(here, 'data');
const SEED = 20270102;
const SPLIT = { train: 0.6, val: 0.2, test: 0.2 };

const fullIndex = readJsonl(path.join(LOGCLASSIFY, 'full_index.jsonl'));
const fullIndexById = new Map(fullIndex.map((r) => [r.bundle, r]));
const bundlesMeta = new Map(readJsonl(path.join(LOGCLASSIFY, 'bundles.jsonl')).map((r) => [r.bundle, r]));
const versionMap = JSON.parse(fs.readFileSync(path.join(LOGCLASSIFY, 'version_map.json'), 'utf8'));
const dedup = JSON.parse(fs.readFileSync(path.join(LOGCLASSIFY, 'dedup_summary.json'), 'utf8'));

// ---- 排除记录（不允许静默跳过） ----
const excluded = []; // {bundle, reason, detail}
const excludedSet = new Set();
const exclude = (bundle, reason, detail = '') => {
  if (excludedSet.has(bundle)) return;
  excludedSet.add(bundle);
  excluded.push({ bundle, reason, detail });
};

// ---- 近重复键 A：代表错误行归一化模板 ----
// 去时间戳/线程前缀/UUID/十六进制串/长数字/绝对路径/版本号尾数

function redactExample(line) {
  return String(line || '')
    .replace(/([?&](?:cookie|accessToken|refresh_token|token|password|api[_-]?key|authorization)=)[^&\s"'<>]+/gi, '$1***')
    .replace(/(\b(?:cookie|accessToken|refresh_token|password|api[_-]?key)\s*[:=]\s*)[^\s,;"']+/gi, '$1***');
}

function normalizeExample(line) {
  return String(line || '')
    .replace(/^\[[^\]]*\]\s*/, '')
    .replace(/^\[[^\]]*\]\s*/, '')
    .replace(/\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g, '<uuid>')
    .replace(/\b[0-9a-fA-F]{12,}\b/g, '<hex>')
    .replace(/(?:[A-Za-z]:\\|\/)[^\s:]+/g, '<path>')
    .replace(/\b\d+(?:\.\d+)+\b/g, '<ver>')
    .replace(/\b\d{2,}\b/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

// ---- 并查集：模板边 + 聚类边 -> 连通分量 ----
const parent = new Map();
const templateHead = new Map(); // tplHash -> 首个 bundle
const find = (b) => {
  const root = parent.get(b);
  if (root === b) return b;
  parent.set(b, find(root));
  return parent.get(b);
};
const union = (a, b) => {
  if (!parent.has(a)) parent.set(a, a);
  if (!parent.has(b)) parent.set(b, b);
  const ra = find(a);
  const rb = find(b);
  if (ra !== rb) parent.set(ra, rb);
};

let templateEdges = 0;
for (const row of fullIndex) {
  const meta = bundlesMeta.get(row.bundle);
  if (!meta) { exclude(row.bundle, 'missing_bundle_meta', 'bundles.jsonl 无该 bundle'); continue; }
  if (meta.server) { exclude(row.bundle, 'server_log', '服务端日志，超出客户端知识库范围'); continue; }
  if (meta.duplicate) { exclude(row.bundle, 'flagged_duplicate', '索引标记 duplicate'); continue; }
  if (!row.category || !row.example) { exclude(row.bundle, 'missing_label_or_example', '缺少类别或代表行'); continue; }
  const tplHash = createHash('sha1').update(normalizeExample(row.example)).digest('hex').slice(0, 16);
  if (!parent.has(row.bundle)) parent.set(row.bundle, row.bundle);
  const head = templateHead.get(tplHash);
  if (head) { union(head, row.bundle); templateEdges += 1; }
  else templateHead.set(tplHash, row.bundle);
}
// 历史近重复聚类（全文相似度聚类，比模板哈希更强）。
// rep 被排除时仍要在成员之间连边，避免同聚类成员被拆到不同 split。
let clusterBundles = 0;
for (const c of dedup.top_clusters || []) {
  const members = (c.members || []).filter((b) => fullIndexById.has(b) && !excludedSet.has(b));
  if (!members.length) continue;
  const anchor = !excludedSet.has(c.rep_bundle) && fullIndexById.has(c.rep_bundle) ? c.rep_bundle : members[0];
  for (const b of members) {
    if (b === anchor) continue;
    union(anchor, b);
    clusterBundles += 1;
  }
}
const components = []; // [{key, members[]}]
const compByRoot = new Map();
for (const b of parent.keys()) {
  const root = find(b);
  if (!compByRoot.has(root)) {
    const comp = { key: `comp:${root}`, members: [] };
    compByRoot.set(root, comp);
    components.push(comp);
  }
  compByRoot.get(root).members.push(b);
}
components.sort((a, b) => (a.key < b.key ? -1 : 1));

// ---- 按分量分层划分（贪心配平 60/20/20） ----
const catOf = (bundle) => fullIndexById.get(bundle).category;
const byCat = new Map(); // dominant category -> [component]
for (const comp of components) {
  const counts = new Map();
  for (const b of comp.members) counts.set(catOf(b), (counts.get(catOf(b)) || 0) + 1);
  const dominant = [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0];
  comp.dominantCategory = dominant;
  if (!byCat.has(dominant)) byCat.set(dominant, []);
  byCat.get(dominant).push(comp);
}
const rng = makeRng(SEED);
const splitOfComp = new Map();
for (const [, list] of byCat) {
  // 巨型分量（数千成员）若纯随机会显著扰动样本级比例；
  // 按大小降序贪心配平：优先填补当前缺口最大的 split。同大小分量顺序由固定种子打乱。
  const arr = list.slice();
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  arr.sort((a, b) => b.members.length - a.members.length || (a.key < b.key ? -1 : 1));
  const total = arr.reduce((n, g) => n + g.members.length, 0);
  const target = { train: total * SPLIT.train, val: total * SPLIT.val, test: total * SPLIT.test };
  const filled = { train: 0, val: 0, test: 0 };
  for (const g of arr) {
    const deficits = Object.keys(target)
      .map((k) => ({ k, d: target[k] - filled[k] }))
      .sort((a, b) => b.d - a.d || (a.k < b.k ? -1 : 1));
    const split = deficits[0].d > 0 ? deficits[0].k
      : Object.keys(filled).reduce((best, k) => (filled[k] - target[k] < filled[best] - target[best] ? k : best), 'train');
    splitOfComp.set(g.key, split);
    filled[split] += g.members.length;
  }
}

// ---- 汇总样本 ----
const datasets = { train: [], val: [], test: [] };
const sampleById = new Map();
for (const comp of components) {
  const split = splitOfComp.get(comp.key);
  for (const bundle of comp.members) {
    const row = fullIndexById.get(bundle);
    const meta = bundlesMeta.get(bundle);
    const ver = versionMap[bundle] || {};
    const sample = {
      id: bundle,
      split,
      group: comp.key,
      groupSize: comp.members.length,
      category: row.category,
      example: redactExample(row.example.slice(0, 200)),
      bytes: meta.bytes,
      mc: ver.mc || null,
      java: ver.java || null,
      loader: ver.loader || null,
    };
    datasets[sample.split].push(sample);
    sampleById.set(sample.id, sample);
  }
}
const samples = [...sampleById.values()];

// ---- 泄漏自查：同分量、同模板哈希、同聚类的成员必须落在同一 split ----
const leakChecks = { crossSplitComponents: 0, crossSplitTemplates: 0, crossSplitClusters: 0 };
{
  const byKey = new Map();
  for (const s of samples) {
    if (!byKey.has(s.group)) byKey.set(s.group, new Set());
    byKey.get(s.group).add(s.split);
  }
  for (const [, set] of byKey) if (set.size > 1) leakChecks.crossSplitComponents += 1;
}
{
  const tplSplits = new Map();
  for (const row of fullIndex) {
    if (excludedSet.has(row.bundle)) continue;
    const s = sampleById.get(row.bundle);
    if (!s) continue;
    const tplHash = createHash('sha1').update(normalizeExample(row.example)).digest('hex').slice(0, 16);
    if (!tplSplits.has(tplHash)) tplSplits.set(tplHash, new Set());
    tplSplits.get(tplHash).add(s.split);
  }
  for (const [, set] of tplSplits) if (set.size > 1) leakChecks.crossSplitTemplates += 1;
  for (const c of dedup.top_clusters || []) {
    const splits = new Set();
    for (const b of c.members || []) {
      const s = sampleById.get(b);
      if (s) splits.add(s.split);
    }
    if (splits.size > 1) leakChecks.crossSplitClusters += 1;
  }
}

const dist = (arr) => {
  const m = {};
  for (const s of arr) m[s.category] = (m[s.category] || 0) + 1;
  return Object.fromEntries(Object.entries(m).sort((a, b) => b[1] - a[1]));
};
const catCounts = {};
for (const s of samples) catCounts[s.category] = (catCounts[s.category] || 0) + 1;
const lowFreq = Object.entries(catCounts).filter(([, v]) => v < 30).map(([k, v]) => ({ category: k, total: v }));

const manifest = {
  generatedAt: new Date().toISOString(),
  seed: SEED,
  splitRatio: SPLIT,
  sources: {
    fullIndexRows: fullIndex.length,
    bundlesRows: bundlesMeta.size,
    excluded: excluded.length,
    exclusionReasons: excluded.reduce((m, e) => { m[e.reason] = (m[e.reason] || 0) + 1; return m; }, {}),
    templateEdges,
    dedupClusterMembersCovered: clusterBundles,
  },
  components: {
    total: components.length,
    singleton: components.filter((c) => c.members.length === 1).length,
    multiSample: components.filter((c) => c.members.length > 1).length,
    largest: Math.max(...components.map((c) => c.members.length)),
  },
  counts: {
    train: datasets.train.length,
    val: datasets.val.length,
    test: datasets.test.length,
  },
  distribution: { train: dist(datasets.train), val: dist(datasets.val), test: dist(datasets.test) },
  leakage: leakChecks,
  lowFreqCategories: lowFreq,
  samples,
  excludedSamples: excluded,
};

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 1) + '\n');

// ---- Markdown 摘要 ----
const md = [];
md.push('# 真实日志评估集划分报告', '');
md.push(`- 生成时间：${manifest.generatedAt}（随机种子 ${SEED}）`);
md.push(`- full_index 行数：${fullIndex.length}；bundles 元数据：${bundlesMeta.size}；排除：${excluded.length}`);
md.push(`- 排除原因：${JSON.stringify(manifest.sources.exclusionReasons)}`);
md.push(`- 泄漏防护：代表行模板哈希边 ${templateEdges} 条 + 历史全文聚类覆盖 ${clusterBundles} 个成员，并查集合成 ${components.length} 个连通分量（最大分量 ${manifest.components.largest} 个样本，单样本分量 ${manifest.components.singleton} 个）`);
md.push(`- 数据集规模：train ${datasets.train.length} / val ${datasets.val.length} / test ${datasets.test.length}（按分量贪心配平 60/20/20）`);
md.push(`- 跨 split 泄漏自查：分量 ${leakChecks.crossSplitComponents}、模板哈希 ${leakChecks.crossSplitTemplates}、历史聚类 ${leakChecks.crossSplitClusters}（均应为 0）`);
md.push('', '## 各 split 类别分布', '');
md.push('| 类别 | train | val | test | 合计 |');
md.push('| --- | --- | --- | --- | --- |');
const cats = Object.keys(catCounts).sort((a, b) => catCounts[b] - catCounts[a]);
for (const c of cats) {
  md.push(`| ${c} | ${manifest.distribution.train[c] || 0} | ${manifest.distribution.val[c] || 0} | ${manifest.distribution.test[c] || 0} | ${catCounts[c]} |`);
}
md.push('', '## 无法可靠评估的低频类别（全量 < 30 条）', '');
md.push(lowFreq.length ? lowFreq.map((x) => `- ${x.category}：${x.total} 条（不单独进入分层指标，只计入整体）`).join('\n') : '- 无');
fs.writeFileSync(path.join(OUT_DIR, 'manifest.md'), md.join('\n') + '\n');

console.log(`train=${datasets.train.length} val=${datasets.val.length} test=${datasets.test.length} components=${components.length} excluded=${excluded.length} leak=${JSON.stringify(leakChecks)}`);

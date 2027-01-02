#!/usr/bin/env node
/**
 * D4.4 独立留出集 / 盲测机制。
 *
 * 原则：
 * - 不进入训练、规则调参或回归 fixture 编写；
 * - 按 manifest 的近重复分量 group 整组留出，同一故障事件的截断版本不会拆散；
 * - 多 session 歧义样本和无法判断样本保留并标记，不直接删除；
 * - 记录数据来源、标签审核状态和数据集版本。
 *
 * 用法：
 *   node scripts/model-experiments/build-holdout.mjs
 *   node scripts/model-experiments/build-holdout.mjs --reserve-batch <batch.json> [--ratio 0.1]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRng, sha256File, readBundle, bundleExists } from './lib/common.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(here, 'data');
const OUT_DIR = path.join(here, 'results', 'd4');
const HOLDOUT_PATH = path.join(DATA_DIR, 'holdout_v1.json');
const REPORT_PATH = path.join(OUT_DIR, 'holdout_v1.md');
const SEED = 20270201;
const TARGET_SAMPLES = 150;
const MAX_GROUP_SIZE = 8;

function shuffle(list, rng) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function excludedIds() {
  const out = new Set();
  const frozenPath = path.join(DATA_DIR, 'eval_test_frozen.json');
  if (fs.existsSync(frozenPath)) {
    const frozen = JSON.parse(fs.readFileSync(frozenPath, 'utf8'));
    for (const row of frozen.ids || []) out.add(typeof row === 'string' ? row : row.id);
  }
  const planPath = path.join(here, 'results', 'log-extraction-audit', 'plan.json');
  if (fs.existsSync(planPath)) {
    const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
    for (const id of plan.usedIds || []) out.add(id);
  }
  const auditPath = path.join(here, 'results', 'audit', 'predictions_audit.jsonl');
  if (fs.existsSync(auditPath)) {
    for (const line of fs.readFileSync(auditPath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        if (row.id) out.add(row.id);
      } catch { /* ignore malformed audit artifact lines */ }
    }
  }
  return out;
}

function excludedGroups(manifest, excluded) {
  const groups = new Set();
  for (const sample of manifest.samples) {
    if (excluded.has(sample.id)) groups.add(sample.group);
  }
  return groups;
}

/**
 * 从未来的审计批次里按 group 预留约 ratio（默认 10%）的样本。
 * 纯函数，不写文件；调用方负责冻结与版本记录。
 */
export function reserveHoldoutFromBatch(batchIds, manifest, existingHoldout = { ids: [] }, { ratio = 0.1, seed = SEED } = {}) {
  const byId = new Map(manifest.samples.map((s) => [s.id, s]));
  const existingIds = new Set((existingHoldout.ids || []).map((row) => (typeof row === 'string' ? row : row.id)));
  const groups = new Map();
  for (const id of batchIds) {
    const sample = byId.get(id);
    if (!sample) continue;
    if (!groups.has(sample.group)) groups.set(sample.group, []);
    groups.get(sample.group).push(sample);
  }
  const candidates = [...groups.entries()]
    .map(([group, rows]) => ({ group, rows }))
    .filter(({ rows }) => !rows.some((r) => existingIds.has(r.id)))
    .sort((a, b) => a.group.localeCompare(b.group));
  const shuffled = shuffle(candidates, makeRng(seed));
  const wantSamples = Math.max(1, Math.round(batchIds.length * ratio));
  const picked = [];
  let count = 0;
  for (const candidate of shuffled) {
    if (count >= wantSamples) break;
    picked.push(candidate);
    count += candidate.rows.length;
  }
  return {
    ids: picked.flatMap(({ rows }) => rows.map((s) => ({
      id: s.id,
      category: s.category,
      group: s.group,
      labelStatus: 'pending_audit',
      source: 'audit-batch-reservation',
    }))),
    groups: picked.map(({ group }) => group),
    requestedSamples: wantSamples,
    selectedSamples: count,
  };
}

function selectInitialSamples(manifest, excluded) {
  const byGroup = new Map();
  for (const sample of manifest.samples) {
    if (!byGroup.has(sample.group)) byGroup.set(sample.group, []);
    byGroup.get(sample.group).push(sample);
  }
  const blockedGroups = excludedGroups(manifest, excluded);
  const groups = [];
  for (const [group, rows] of byGroup.entries()) {
    if (blockedGroups.has(group)) continue;
    if (rows.length > MAX_GROUP_SIZE) continue;
    if (!rows.every((row) => row.split === 'test')) continue;
    groups.push({ group, rows, category: rows[0].category });
  }
  const byCategory = new Map();
  for (const g of groups) {
    if (!byCategory.has(g.category)) byCategory.set(g.category, []);
    byCategory.get(g.category).push(g);
  }
  const categories = [...byCategory.keys()].sort();
  const queues = new Map(categories.map((cat, index) => [cat, shuffle(byCategory.get(cat), makeRng(SEED + index * 7919))]));
  const selectedGroups = [];
  let total = 0;
  let offset = 0;
  while (total < TARGET_SAMPLES) {
    let added = false;
    for (const cat of categories) {
      const row = queues.get(cat)[offset];
      if (!row) continue;
      selectedGroups.push(row);
      total += row.rows.length;
      added = true;
      if (total >= TARGET_SAMPLES) break;
    }
    if (!added) break;
    offset += 1;
  }
  return { selectedGroups };
}

export async function buildHoldout({ write = true } = {}) {
  const manifestPath = path.join(DATA_DIR, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const excluded = excludedIds();
  const { selectedGroups } = selectInitialSamples(manifest, excluded);
  const { segmentSessions } = await import('../../src/components/errorSearch/sessions.js');
  const ids = [];
  const counts = {
    total: 0,
    explicitRoot: 0,
    multiCandidate: 0,
    multiSessionAmbiguous: 0,
    unjudgeable: 0,
    pendingLabelAudit: 0,
  };
  for (const g of selectedGroups) {
    for (const sample of g.rows) {
      let structure = 'single_session';
      let flags = [];
      let readable = false;
      if (!bundleExists(sample.id)) {
        structure = 'unreadable';
        flags.push('bundle_not_readable');
      } else {
        try {
          const text = readBundle(sample.id);
          readable = true;
          const seg = segmentSessions(text);
          if (seg.ambiguities?.length) {
            structure = 'multi_session_ambiguous';
            flags.push('multi_session_ambiguous');
          } else if ((seg.sessions?.length || 0) > 1) {
            structure = 'multi_session';
            flags.push('multi_session');
          }
          if (!String(sample.example || '').trim() || sample.category === '其他/未知') {
            flags.push('unjudgeable_reference');
          }
        } catch {
          structure = 'unreadable';
          flags.push('bundle_not_readable');
        }
      }
      if (sample.category === '其他/未知') flags.push('unjudgeable_reference');
      if (sample.category === '其他/未知' || structure === 'unreadable') counts.unjudgeable += 1;
      if (structure === 'multi_session_ambiguous') counts.multiSessionAmbiguous += 1;
      counts.pendingLabelAudit += 1;
      counts.total += 1;
      ids.push({
        id: sample.id,
        category: sample.category,
        group: sample.group,
        split: sample.split,
        labelStatus: 'pending_audit',
        auditStatus: 'not_reviewed',
        structure,
        flags: [...new Set(flags)],
        source: 'manifest-test-holdout',
        readable,
      });
    }
  }
  const dataset = {
    schema: 'd4-holdout-v1',
    version: 'holdout-v1',
    split: 'test',
    createdAt: '2027-01-02',
    seed: SEED,
    description: 'D4.4 独立留出集：按 manifest 近重复 group 整组冻结，不进入训练、规则调参或回归 fixture 编写。',
    dataSource: {
      manifest: 'scripts/model-experiments/data/manifest.json',
      manifestSha256: sha256File(manifestPath),
      bundleRoot: '/home/HDD/logshare/logshare-logs-20261212',
      selection: `manifest test split，近重复 group 整组，groupSize<=${MAX_GROUP_SIZE}，排除已用于 D1-D3 冻结评估/审计批次/人工审计的 id 所在 group，目标 ${TARGET_SAMPLES} 条`,
    },
    labelAuditStatus: 'pending_audit',
    labelPolicy: {
      rootBuckets: ['explicit_root', 'multi_candidate', 'multi_session_ambiguous', 'unjudgeable'],
      keepAmbiguousSamples: true,
      note: '样本只冻结，不参与规则调参/训练/fixture；根因标签由后续人工盲审填写。',
    },
    counts,
    groups: selectedGroups.map((g) => g.group),
    ids,
  };
  // 评估工具兼容字段：eval_test_frozen.json 同形 ids 列表，可供 --sample-file 使用
  dataset.ids = ids.map((row) => ({
    ...row,
    id: row.id,
  }));
  if (write) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(HOLDOUT_PATH, `${JSON.stringify(dataset, null, 2)}\n`);
    const lines = [
      '# D4.4 独立留出集 holdout-v1',
      '',
      `- 版本：holdout-v1（schema=d4-holdout-v1），冻结日期：2027-01-02`,
      `- 来源：manifest test split 的近重复 group 整组；manifest sha256=\`${dataset.dataSource.manifestSha256}\``,
      `- 选择：groupSize<=${MAX_GROUP_SIZE}，排除 D1-D3 冻结评估/审计批次/人工审计占用 group；目标 ${TARGET_SAMPLES} 条`,
      `- 标签审核状态：pending_audit（尚未人工盲审；不参与训练、规则调参、回归 fixture）`,
      `- 总样本：${counts.total}；group 数：${dataset.groups.length}`,
      '',
      '## 样本结构分类（冻结时自动检测）',
      '',
      `- 明确根因样本（已完成人工标签）：${counts.explicitRoot}（待审）`,
      `- 多候选样本（已完成人工标签）：${counts.multiCandidate}（待审）`,
      `- 多 session 歧义样本：${counts.multiSessionAmbiguous}（保留，不删除）`,
      `- 无法判断样本（无法读取或参考类别为其他/未知）：${counts.unjudgeable}（保留，标记 unjudgeable_reference / bundle_not_readable）`,
      `- 待根因盲审样本：${counts.pendingLabelAudit}`,
      '',
      '## 后续批次持续留出',
      '',
      '- 每批审计样本按 manifest group 整组预留约 10%（`reserveHoldoutFromBatch`），已进入 holdout 的 group 不再进入训练/调参队列。',
      '- 审计标签补齐后按 explicit_root / multi_candidate / multi_session_ambiguous / unjudgeable 四类统计报告。',
    ];
    fs.writeFileSync(REPORT_PATH, `${lines.join('\n')}\n`);
  }
  return dataset;
}

async function main() {
  const args = process.argv.slice(2);
  const reserveIndex = args.indexOf('--reserve-batch');
  if (reserveIndex >= 0) {
    const batchPath = args[reserveIndex + 1];
    if (!batchPath) throw new Error('缺少 --reserve-batch <batch.json>');
    const ratio = Number(args[args.indexOf('--ratio') + 1] || 0.1);
    const manifest = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'manifest.json'), 'utf8'));
    const existing = fs.existsSync(HOLDOUT_PATH) ? JSON.parse(fs.readFileSync(HOLDOUT_PATH, 'utf8')) : { ids: [] };
    const batch = JSON.parse(fs.readFileSync(path.resolve(batchPath), 'utf8'));
    const batchIds = Array.isArray(batch) ? batch : (batch.ids || (batch.tasks || []).flatMap((t) => t.ids || []));
    const reserved = reserveHoldoutFromBatch(batchIds, manifest, existing, { ratio });
    const merged = {
      ...existing,
      reservedBatches: [...(existing.reservedBatches || []), {
        batchPath,
        ratio,
        reservedAt: '2027-01-02',
        groups: reserved.groups,
      }],
      ids: [...existing.ids, ...reserved.ids],
    };
    merged.counts = { ...(existing.counts || {}), total: merged.ids.length };
    fs.writeFileSync(HOLDOUT_PATH, `${JSON.stringify(merged, null, 2)}\n`);
    console.log(`reserved samples=${reserved.selectedSamples} groups=${reserved.groups.length}`);
    return;
  }
  const dataset = await buildHoldout({ write: true });
  console.log(`holdout v1 samples=${dataset.counts.total} groups=${dataset.groups.length} ambiguous=${dataset.counts.multiSessionAmbiguous} unjudgeable=${dataset.counts.unjudgeable}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}

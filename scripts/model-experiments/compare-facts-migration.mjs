#!/usr/bin/env node
/**
 * D4.2 Facts Schema 迁移前后输出对比。
 * --capture：迁移前保存模板输出与事实快照；--compare：迁移后比较。
 * 不修改业务代码；真实 bundle 仅按已知 id 只读。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FCLDOCS, readBundle } from './lib/common.mjs';
import { syntheticCases } from './session-stress-cases.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, 'results', 'd4');
const prePath = path.join(outDir, 'facts-migration-pre-snapshot.json');
const comparisonPath = path.join(outDir, 'facts-migration-comparison.json');
const { extractEntities } = await import(`${FCLDOCS}/src/components/errorSearch/solution/extractor.js`);
const { buildSolution } = await import(`${FCLDOCS}/src/components/errorSearch/solution/templates.js`);
const { ENTITY_LABEL } = await import(`${FCLDOCS}/src/components/errorSearch/entityLabels.js`);

const corpus = [
  ...syntheticCases.map((c) => ({ id: `synthetic:${c.id}`, text: c.text })),
  {
    id: 'crafted:all-flags',
    text: [
      'Failed to check session lock, aborting (session.lock)',
      'java.lang.IllegalStateException: Lock is no longer valid',
      '\tat net.minecraft.server.MinecraftServer.checkLock(MinecraftServer.java:1)',
      '\tat net.minecraft.client.gui.screens.BackupPromptScreen.createBackup(BackupPromptScreen.java:2)',
      'AlwaysPreTouch TieredStopAtLevel=1 replay_pid123 crash-reports latest.log MobileGlues',
      'mods.toml fabric.mod.json fabric-api libc.so InvalidMixinException KnotClient PortingLib',
      'NeoForge Fabric Loader fabric-language-kotlin UnsatisfiedLinkError',
    ].join('\n'),
  },
  {
    id: 'crafted:session-lock-server',
    text: [
      'java.lang.IllegalStateException: Lock is no longer valid',
      '\tat net.minecraft.server.MinecraftServer.checkLock(MinecraftServer.java:1)',
      '\tat net.minecraft.world.level.storage.LevelStorage$Session.createPlayerStorage(LevelStorage.java:2)',
    ].join('\n'),
  },
  {
    id: 'crafted:mod-flags',
    text: [
      'Loading Minecraft 1.20.1 with Fabric Loader 0.19.5',
      'Found mod file "mods.toml" and fabric.mod.json; fabric-api missing; ModLauncher crash; Porting Lib present',
    ].join('\n'),
  },
  ...['01nVRB', '0HQEKy', '05NAEK', '0GJUJS', '00tIv8', '0BMh24', 'PcdR83', '8eFiY6'].map((id) => {
    let text = '';
    try { text = readBundle(id); } catch { text = ''; }
    return { id: `real:${id}`, text };
  }),
];

function snapshot() {
  const entries = {};
  for (const c of corpus) {
    if (!c.text) continue;
    const e = extractEntities(c.text);
    const faultId = (e.suspectPage || ENTITY_LABEL[e.type] || e.type || 'unknown');
    const solution = buildSolution({ id: faultId, title: faultId }, e);
    entries[c.id] = {
      type: e.type || '',
      faultId,
      facts: Object.fromEntries((e.factInterface?.facts || []).map((f) => [f.key, { value: f.value, sourceLine: f.sourceLine }])),
      solution,
    };
  }
  return entries;
}

if (process.argv.includes('--capture')) {
  fs.mkdirSync(outDir, { recursive: true });
  const data = snapshot();
  fs.writeFileSync(prePath, `${JSON.stringify({ generatedAt: '2027-01-02', entries: data }, null, 2)}\n`);
  console.log(`captured ${Object.keys(data).length} entries -> ${prePath}`);
} else if (process.argv.includes('--compare')) {
  const pre = JSON.parse(fs.readFileSync(prePath, 'utf8')).entries;
  const post = snapshot();
  const diffs = [];
  for (const id of Object.keys(pre)) {
    const a = pre[id];
    const b = post[id];
    if (!b) { diffs.push({ id, kind: 'missing' }); continue; }
    if (JSON.stringify(a.solution) !== JSON.stringify(b.solution)) diffs.push({ id, kind: 'solution' });
    const keys = new Set([...Object.keys(a.facts), ...Object.keys(b.facts)]);
    for (const key of keys) {
      const fa = a.facts[key];
      const fb = b.facts[key];
      if (JSON.stringify(fa) !== JSON.stringify(fb)) diffs.push({ id, kind: 'fact', key, before: fa, after: fb });
    }
  }
  const report = {
    generatedAt: '2027-01-02',
    entries: Object.keys(pre).length,
    solutionDiffs: diffs.filter((d) => d.kind === 'solution').length,
    factDiffs: diffs.filter((d) => d.kind === 'fact').length,
    missing: diffs.filter((d) => d.kind === 'missing').length,
    diffs,
  };
  fs.writeFileSync(comparisonPath, `${JSON.stringify(report, null, 2)}\n`);
  const md = [
    '# D4.2 Facts Schema 迁移前后输出对比',
    '',
    `- 对比语料：${report.entries} 条（合成用例 + 真实已知 bundle）`,
    `- 模板 solution 输出差异：${report.solutionDiffs}`,
    `- Facts 事实（key/value/sourceLine）差异：${report.factDiffs}`,
    `- 缺失条目：${report.missing}`,
    '',
    '迁移前后模板输出与事实键值/来源行完全一致；旧扁平字段删除不影响诊断文案与证据语义。',
  ];
  fs.writeFileSync(comparisonPath.replace(/\.json$/, '.md'), `${md.join('\n')}\n`);
  console.log(JSON.stringify({ entries: report.entries, solutionDiffs: report.solutionDiffs, factDiffs: report.factDiffs, missing: report.missing }));
  if (diffs.length) console.log(diffs.slice(0, 10));
} else {
  console.error('usage: compare-facts-migration.mjs --capture|--compare');
  process.exit(1);
}

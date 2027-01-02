#!/usr/bin/env node
/**
 * 为下一批日志抽取审计分配 5 个只读子任务（每个 30 份 train 日志）。
 * 只更新审计计划，不修改生产文件、规则、文档或模型。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  appendAuditBatch,
  selectNextAuditBatch,
} from './lib/logAudit.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, 'results', 'log-extraction-audit');
const planPath = path.join(outDir, 'plan.json');
const manifest = JSON.parse(fs.readFileSync(path.join(here, 'data', 'manifest.json'), 'utf8'));
const plan = fs.existsSync(planPath)
  ? JSON.parse(fs.readFileSync(planPath, 'utf8'))
  : {
      description: '只读日志抽取与补全审计；仅 train split；每批 5 个子任务 × 30 份；子任务不得修改文件。',
      seed: 20270102,
      batches: [],
      usedIds: [],
    };

const batch = selectNextAuditBatch(manifest.samples, plan, plan.seed || 20270102);
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(planPath, `${JSON.stringify(appendAuditBatch(plan, batch), null, 2)}\n`);
fs.writeFileSync(path.join(outDir, `batch-${batch.batch}.json`), `${JSON.stringify(batch, null, 2)}\n`);

console.log(`batch=${batch.batch} tasks=${batch.tasks.length} logs=${batch.tasks.length * 30} remaining=${batch.remaining}`);
for (const task of batch.tasks) {
  const file = `/tmp/opencode/d4-batch${batch.batch}-task${task.task}.txt`;
  fs.writeFileSync(file, `${task.ids.join('\n')}\n`);
  console.log(`task${task.task}: ${file}`);
}

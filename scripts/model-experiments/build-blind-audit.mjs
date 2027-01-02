#!/usr/bin/env node
/**
 * D4.1 holdout-v1 人工盲审清单生成器。
 *
 * 输出独立 JSONL 审计文件：
 * - 只含 id / group / bundlePath / 预设允许标签 / 空白待填字段；
 * - 不包含模型预测、规则预测、参考类别、manifest example 或任何系统结论；
 * - 人工标签字段不会被自动填充。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256File } from './lib/common.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const HOLDOUT_PATH = path.join(here, 'data', 'holdout_v1.json');
const OUT_DIR = path.join(here, 'results', 'd4');
const AUDIT_JSONL = path.join(OUT_DIR, 'holdout_v1_blind_audit.jsonl');
const AUDIT_README = path.join(OUT_DIR, 'holdout_v1_blind_audit_README.md');
export const BUNDLE_ROOT = '/home/HDD/logshare/logshare-logs-20261212';
export const BLIND_ALLOWED_LABELS = ['confirmed_root_cause', 'multiple_candidates', 'multi_session', 'unclear', 'insufficient_evidence'];

function buildAuditRows(holdout) {
  return holdout.ids.map((row) => ({
    id: row.id,
    group: row.group,
    bundlePath: `${BUNDLE_ROOT}/${row.id}`,
    allowedLabels: BLIND_ALLOWED_LABELS,
    label: '',
    evidenceLines: [],
    notes: '',
    reviewer: '',
    reviewedAt: '',
    auditStatus: 'pending_manual_audit',
  }));
}

export function buildBlindAudit({ write = true } = {}) {
  const holdout = JSON.parse(fs.readFileSync(HOLDOUT_PATH, 'utf8'));
  const rows = buildAuditRows(holdout);
  if (write) {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(AUDIT_JSONL, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`);
    const readme = [
      '# holdout-v1 独立人工盲审说明',
      '',
      `- 样本来源：\`${path.relative(path.join(here, '..', '..'), HOLDOUT_PATH)}\`（version=${holdout.version}，sha256=\`${sha256File(HOLDOUT_PATH)}\`）`,
      `- 审计文件：\`${path.relative(path.join(here, '..', '..'), AUDIT_JSONL)}\`（${rows.length} 行 JSONL，每行一个样本）`,
      `- 日志位置：\`${BUNDLE_ROOT}/<id>\`（按 id 只读对应 bundle；审计员自行查看日志原文）`,
      '',
      '## 盲审规则',
      '',
      '- 本审计文件不包含模型预测、规则候选、参考类别、manifest example 或 session 结构标记，避免提前影响判断。',
      '- 审计员只根据日志原文填写 `label`，不得参考系统预测；不得自动用模型/规则结果回填。',
      '- 允许标签：`confirmed_root_cause`、`multiple_candidates`、`multi_session`、`unclear`、`insufficient_evidence`。',
      '- `evidenceLines` 填日志原文行号/可定位片段；`notes` 记录判断理由；`reviewer` / `reviewedAt` 记录审核信息。',
      '- 未审核样本保持 `auditStatus="pending_manual_audit"`、`label=""`，不得视为已确认正确。',
      '',
      '## 允许标签含义',
      '',
      '- `confirmed_root_cause`：能够从原文确认唯一根因。',
      '- `multiple_candidates`：存在多个无法互相归因的候选根因。',
      '- `multi_session`：多进程/多会话样本，根因归属依赖会话判断。',
      '- `unclear`：日志不足以让审核者判断。',
      '- `insufficient_evidence`：关键日志缺失/不可读/关键证据不足。',
    ];
    fs.writeFileSync(AUDIT_README, `${readme.join('\n')}\n`);
  }
  return { rows, allowedLabels: BLIND_ALLOWED_LABELS };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { rows } = buildBlindAudit({ write: true });
  console.log(`blind audit rows=${rows.length} labels=${BLIND_ALLOWED_LABELS.length}`);
}

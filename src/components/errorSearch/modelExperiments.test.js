import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { LABEL_TO_CATEGORY } from '../../../scripts/model-experiments/lib/common.mjs';

const sha256 = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));

describe('D1-D3 模型实验产物约束', () => {
  const config = readJson('scripts/model-experiments/d3/configs.json');
  const production = readJson('static/models/log-cls/meta.json');

  it('生产模型架构、维度与标签数保持不变', () => {
    expect(production.architecture).toBe('evidence-chain-v1');
    expect(production.dim).toBe(16384);
    expect(production.labels).toHaveLength(154);
    expect(sha256('static/models/log-cls/weights.bin')).toBe(config.baseModel.weightsSha256);
    expect(sha256('scripts/model-experiments/d3/original-production/weights.bin')).toBe(config.originalBaseline.weightsSha256);
    expect(sha256('scripts/model-experiments/d3/base-untuned/weights.bin')).toBe(config.trainingBase.weightsSha256);
  });

  it('难负样本数据只引用现有 154 个标签且不含空样例', () => {
    const data = readJson('scripts/model-experiments/d3/hardneg-data.json');
    const labelIds = new Set(production.labels.map((l) => l.id));
    const examples = data.examples || {};
    expect(Object.keys(examples).length).toBeGreaterThan(0);
    for (const [label, lines] of Object.entries(examples)) {
      expect(labelIds.has(label)).toBe(true);
      expect(Array.isArray(lines)).toBe(true);
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) expect(typeof line === 'string' && line.trim().length > 0).toBe(true);
    }
    expect(sha256('scripts/model-experiments/d3/hardneg-data.json')).toBe(config.hardNegativeData.sha256);
    expect(sha256(config.weakScanData.path)).toBe(config.weakScanData.sha256);
  });

  it('冻结测试集固定为 284 个 test 样本且无重复', () => {
    const frozen = readJson('scripts/model-experiments/data/eval_test_frozen.json');
    expect(frozen.split).toBe('test');
    expect(frozen.ids).toHaveLength(284);
    expect(new Set(frozen.ids.map((x) => x.id)).size).toBe(284);
    expect(sha256('scripts/model-experiments/data/eval_test_frozen.json')).toBe(config.frozenTest.sha256);
  });

  it('全部生产标签都有粗类别对齐映射，避免评估漏算', () => {
    const missing = production.labels.map((l) => l.id).filter((id) => !LABEL_TO_CATEGORY[id]);
    expect(missing).toEqual([]);
  });

  it('隔离实验模型保持相同架构与标签数，且不覆盖生产权重', () => {
    const productionSha = sha256('static/models/log-cls/weights.bin');
    for (const run of config.runs.filter((r) => r.name !== 'baseline')) {
      const meta = readJson(`${run.modelDir}/meta.json`);
      expect(meta.architecture).toBe('evidence-chain-v1');
      expect(meta.dim).toBe(16384);
      expect(meta.labels).toHaveLength(154);
      const sha = sha256(`${run.modelDir}/weights.bin`);
      expect(sha).toBe(run.weightsSha256);
      if (run.name === config.promoted.name) expect(sha).toBe(productionSha);
      else expect(sha).not.toBe(productionSha);
    }
    expect(config.promoted.weightsSha256).toBe(productionSha);
  });
});

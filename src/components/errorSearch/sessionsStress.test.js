import { describe, expect, it } from 'vitest';
import { segmentSessions } from './sessions.js';
import { syntheticCases } from '../../../scripts/model-experiments/session-stress-cases.mjs';

describe('D4.1 session 分段压力用例', () => {
  it.each(syntheticCases)('$id', (testCase) => {
    const seg = segmentSessions(testCase.text);
    const expected = testCase.expected;
    expect(seg.sessions).toHaveLength(expected.sessions);
    expect(seg.sessions.map((s) => s.status)).toEqual(expected.statuses);
    expect(seg.sessions.flatMap((s) => s.exitCodes)).toEqual(expected.exits);
    if (expected.ambiguous) {
      expect(seg.ambiguities.length).toBeGreaterThan(0);
    } else {
      expect(seg.ambiguities).toHaveLength(0);
    }
  });
});

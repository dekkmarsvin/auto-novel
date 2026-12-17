import { describe, expect, it, vi } from 'vite-plus/test';
import { SegmentExecutor } from '../src/executor/segment/executor';
describe('source context across independent inputs', () => {
  it('cache reuse keeps later context tied to its own original source', async () => {
    const get = vi.fn(async (key: string) =>
      key === 'a1' ? ['cached translation'] : undefined,
    );
    const set = vi.fn(async () => {});
    const calls: Array<{ line: string; previous?: string }> = [];
    const pipeline = new SegmentExecutor(
      {
        getCacheKey: ({ lines }) => lines[0],
        translate: async ({ lines, context }) => {
          calls.push({ line: lines[0], previous: context?.previousSource });
          return lines.map((line) => `translated:${line}`);
        },
      },
      { requestConcurrency: 3, segmentLength: 1, cache: { get, set } },
    );
    const run = { signal: new AbortController().signal, onProgress: vi.fn() };
    const [a, b] = await Promise.all([
      pipeline.translate({ lines: ['a1', 'a2'] }, run),
      pipeline.translate({ lines: ['b1', 'b2'] }, run),
    ]);
    expect(a).toEqual(['cached translation', 'translated:a2']);
    expect(b).toEqual(['translated:b1', 'translated:b2']);
    expect(calls.find(({ line }) => line === 'a2')?.previous).toBe('a1');
    expect(calls.find(({ line }) => line === 'b2')?.previous).toBe('b1');
    expect(calls.map(({ line }) => line)).not.toContain('a1');
    expect(set).toHaveBeenCalledTimes(3);
  });
});

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';

import { TranslationRejected } from '../../src/errors';
import { SakuraCapacityGate } from '../../src/translator/sakura-capacity';
import { createOpenAiApi } from '../../src/translator/sakura-client';
import {
  SakuraTranslator,
  type SakuraTranslatorConfig,
} from '../../src/translator/sakura';

import type { Translator } from '../../src/types';

const OUTAGE_LOG = '服务暂无可用节点，每 30 秒重试一次，可随时停止翻译器';
const RECOVERY_LOG = '服务已恢复，继续翻译';

// 与线上网关一致：JSON 正文却声明为 text/plain，ky 的 error.data 是字符串。
const noServers = () =>
  new Response('{"status": "no servers to try"}', {
    status: 500,
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });

const completion = (content: string) =>
  Response.json({
    choices: [{ message: { content } }],
    usage: { completion_tokens: 1 },
  });

let chatCalls = 0;
function stubGateway(respond: (call: number) => Response | Promise<Response>) {
  chatCalls = 0;
  vi.stubGlobal('fetch', async (input: Request | string) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.endsWith('/models')) return Response.json({ data: [] });
    return respond(++chatCalls);
  });
}

const createTranslator = (config: Partial<SakuraTranslatorConfig> = {}) =>
  SakuraTranslator.create({
    endpoint: 'https://sakura.test',
    waitForCapacity: true,
    ...config,
  });

function translate(
  translator: Translator,
  lines = ['原文'],
  controller = new AbortController(),
) {
  return translator.translate(
    { lines },
    { signal: controller.signal, onProgress: () => {} },
  );
}

const nextProbe = () => vi.advanceTimersByTimeAsync(30_000);
const settle = () => vi.advanceTimersByTimeAsync(0);
const logCount = (log: ReturnType<typeof vi.fn>, message: string) =>
  log.mock.calls.filter(([logged]) => logged === message).length;

describe('Sakura 无可用节点', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('缺省不等待，三次后失败', async () => {
    stubGateway(noServers);
    const translator = await createTranslator({ waitForCapacity: undefined });
    await expect(translate(translator)).rejects.toThrow(
      /重试次数过多.*no servers to try/,
    );
    expect(chatCalls).toBe(3);
  });

  it.each([
    ['无节点时等待，恢复后返回译文', noServers],
    [
      'JSON 类型的同一错误也会等待',
      () => Response.json({ status: 'no servers to try' }, { status: 500 }),
    ],
  ])('%s', async (_name, outage) => {
    stubGateway((call) => (call <= 4 ? outage() : completion('译文')));
    const result = translate(await createTranslator());
    await vi.advanceTimersByTimeAsync(4 * 30_000);
    await expect(result).resolves.toEqual(['译文']);
    expect(chatCalls).toBe(5);
  });

  it('停机期间只有一个试探请求', async () => {
    let available = false;
    stubGateway(() => (available ? completion('译文') : noServers()));
    const translator = await createTranslator({ requestConcurrency: 3 });
    const results = Promise.all(
      ['甲', '乙', '丙'].map((line) => translate(translator, [line])),
    );
    await settle();
    expect(chatCalls).toBe(3);
    for (const calls of [4, 5, 6]) {
      await nextProbe();
      expect(chatCalls).toBe(calls);
    }
    available = true;
    await nextProbe();
    await expect(results).resolves.toEqual([['译文'], ['译文'], ['译文']]);
    expect(chatCalls).toBe(9);
  });

  it('停机与恢复各记录一次日志', async () => {
    let available = false;
    stubGateway(() => (available ? completion('译文') : noServers()));
    const log = vi.fn();
    const translator = await createTranslator({ requestConcurrency: 2, log });
    const controller = new AbortController();
    const cancelled = expect(
      translate(translator, ['甲'], controller),
    ).rejects.toMatchObject({ name: 'AbortError' });
    const result = translate(translator, ['乙']);
    await settle();
    await nextProbe();
    // 试探者交接仍属同一次停机。
    controller.abort();
    await cancelled;
    await nextProbe();
    available = true;
    await nextProbe();
    await expect(result).resolves.toEqual(['译文']);
    expect(logCount(log, OUTAGE_LOG)).toBe(1);
    expect(logCount(log, RECOVERY_LOG)).toBe(1);
  });

  it('等待时取消立即结束', async () => {
    stubGateway(noServers);
    const translator = await createTranslator();
    const controller = new AbortController();
    const cancelled = expect(
      translate(translator, ['原文'], controller),
    ).rejects.toMatchObject({ name: 'AbortError' });
    await settle();
    expect(chatCalls).toBe(1);
    controller.abort();
    await cancelled;
    await settle();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(chatCalls).toBe(1);
  });

  it('等待中的分段被兄弟失败取消时不记为失败', async () => {
    stubGateway(noServers);
    const log = vi.fn();
    const translator = await createTranslator({ log });
    const controller = new AbortController();
    const outcome = translator
      .translateSegment({
        lines: ['原文'],
        signal: controller.signal,
        attempt: 0,
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    await settle();
    // 兄弟分段失败时，执行器以该错误本身取消，而不是 AbortError。
    const sibling = new Error('翻译失败');
    controller.abort(sibling);
    const error = await outcome;
    expect(error).not.toBeInstanceOf(TranslationRejected);
    expect(error).toBe(sibling);
    expect(log).not.toHaveBeenCalledWith(expect.stringContaining('API 错误'));
  });

  it('试探者取消后只由一个请求接手', async () => {
    let available = false;
    stubGateway(() => (available ? completion('译文') : noServers()));
    const log = vi.fn();
    const translator = await createTranslator({ requestConcurrency: 3, log });
    const controller = new AbortController();
    const cancelled = expect(
      translate(translator, ['甲'], controller),
    ).rejects.toMatchObject({ name: 'AbortError' });
    const results = Promise.all(
      ['乙', '丙'].map((line) => translate(translator, [line])),
    );
    await settle();
    expect(chatCalls).toBe(3);
    controller.abort();
    await cancelled;
    await settle();
    expect(chatCalls).toBe(3);
    await nextProbe();
    expect(chatCalls).toBe(4);
    available = true;
    await nextProbe();
    await expect(results).resolves.toEqual([['译文'], ['译文']]);
    expect(logCount(log, OUTAGE_LOG)).toBe(1);
  });

  it('取消排队中的请求后移出队列，恢复时放行其余请求', async () => {
    let available = false;
    stubGateway(() => (available ? completion('译文') : noServers()));
    const translator = await createTranslator({ requestConcurrency: 4 });
    const prober = new AbortController();
    const queued = new AbortController();
    const [probing, cancelled] = [
      ['甲', prober] as const,
      ['乙', queued] as const,
    ].map(([line, controller]) =>
      expect(translate(translator, [line], controller)).rejects.toMatchObject({
        name: 'AbortError',
      }),
    );
    const results = Promise.all(
      ['丙', '丁'].map((line) => translate(translator, [line])),
    );
    await settle();
    expect(chatCalls).toBe(4);

    queued.abort();
    await cancelled;
    await settle();
    expect(chatCalls).toBe(4);
    // 已取消的请求若仍在队列中，试探权会交给它而无人接手。
    prober.abort();
    await probing;
    await nextProbe();
    expect(chatCalls).toBe(5);

    available = true;
    await nextProbe();
    await expect(results).resolves.toEqual([['译文'], ['译文']]);
    expect(chatCalls).toBe(7);
    await expect(translate(translator, ['戊'])).resolves.toEqual(['译文']);
    expect(chatCalls).toBe(8);
  });

  it('接手者刚当选就取消时交给下一个请求', async () => {
    let available = false;
    stubGateway(() => (available ? completion('译文') : noServers()));
    const api = createOpenAiApi('https://sakura.test', 'no-key');
    const gate = new SakuraCapacityGate(vi.fn());
    const run = ({ signal }: AbortController) =>
      gate.run(
        () =>
          api.createChatCompletions(
            { model: '', messages: [] },
            { signal, timeout: false },
          ),
        signal,
      );
    const [first, second, third] = [1, 2, 3].map(() => new AbortController());
    const aborted = [first, second].map((controller) =>
      expect(run(controller)).rejects.toMatchObject({ name: 'AbortError' }),
    );
    const result = run(third);
    await settle();
    expect(chatCalls).toBe(3);

    // 当选时移除排队监听器；借此让取消落在当选与恢复执行之间。
    const remove = second.signal.removeEventListener.bind(second.signal);
    vi.spyOn(second.signal, 'removeEventListener').mockImplementationOnce(
      (...args) => {
        remove(...args);
        second.abort();
      },
    );
    first.abort();
    await Promise.all(aborted);
    await settle();
    expect(chatCalls).toBe(3);
    await nextProbe();
    expect(chatCalls).toBe(4);
    available = true;
    await nextProbe();
    await expect(result).resolves.toMatchObject({
      choices: [{ message: { content: '译文' } }],
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('并发为 1 时取消试探者，下一章仍受间隔限制', async () => {
    let available = false;
    stubGateway(() => (available ? completion('译文') : noServers()));
    const translator = await createTranslator({ requestConcurrency: 1 });
    const controller = new AbortController();
    const cancelled = expect(
      translate(translator, ['甲'], controller),
    ).rejects.toMatchObject({ name: 'AbortError' });
    const result = translate(translator, ['乙']);
    await vi.advanceTimersByTimeAsync(5_000);
    controller.abort();
    await cancelled;
    await settle();
    expect(chatCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(24_999);
    expect(chatCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(chatCalls).toBe(2);
    available = true;
    await nextProbe();
    await expect(result).resolves.toEqual(['译文']);
  });

  it('停机状态闲置超过间隔后，新请求立即试探', async () => {
    let available = false;
    stubGateway(() => (available ? completion('译文') : noServers()));
    const translator = await createTranslator({ requestConcurrency: 1 });
    const controller = new AbortController();
    const cancelled = expect(
      translate(translator, ['甲'], controller),
    ).rejects.toMatchObject({ name: 'AbortError' });
    await settle();
    controller.abort();
    await cancelled;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(chatCalls).toBe(1);
    const result = translate(translator, ['乙']);
    await settle();
    expect(chatCalls).toBe(2);
    available = true;
    await nextProbe();
    await expect(result).resolves.toEqual(['译文']);
  });

  it('停机前发出的请求成功不视为恢复', async () => {
    let available = false;
    let succeedEarlier!: () => void;
    const earlier = new Promise<Response>((resolve) => {
      succeedEarlier = () => resolve(completion('先发'));
    });
    stubGateway((call) => {
      if (call === 2) return earlier;
      return available ? completion('译文') : noServers();
    });
    const log = vi.fn();
    const translator = await createTranslator({ requestConcurrency: 2, log });
    const waiting = translate(translator, ['甲']);
    const sentBefore = translate(translator, ['乙']);
    await settle();
    expect(chatCalls).toBe(2);
    succeedEarlier();
    await expect(sentBefore).resolves.toEqual(['先发']);
    expect(logCount(log, RECOVERY_LOG)).toBe(0);
    await nextProbe();
    available = true;
    await nextProbe();
    await expect(waiting).resolves.toEqual(['译文']);
    expect(logCount(log, OUTAGE_LOG)).toBe(1);
    expect(logCount(log, RECOVERY_LOG)).toBe(1);
  });

  it('进入等待与恢复时各通知一次', async () => {
    let available = false;
    stubGateway(() => (available ? completion('译文') : noServers()));
    const onCapacityWait = vi.fn();
    const translator = await createTranslator({
      requestConcurrency: 2,
      onCapacityWait,
    });
    expect(onCapacityWait).not.toHaveBeenCalled();
    const results = Promise.all(
      ['甲', '乙'].map((line) => translate(translator, [line])),
    );
    await settle();
    await nextProbe();
    expect(onCapacityWait.mock.calls).toEqual([[true]]);
    available = true;
    await nextProbe();
    await results;
    expect(onCapacityWait.mock.calls).toEqual([[true], [false]]);
  });

  it('只有最后一个等待者取消时才通知等待结束', async () => {
    stubGateway(noServers);
    const onCapacityWait = vi.fn();
    const translator = await createTranslator({
      requestConcurrency: 2,
      onCapacityWait,
    });
    const controllers = [new AbortController(), new AbortController()];
    const cancelled = controllers.map((controller, index) =>
      expect(
        translate(translator, [`原文${index}`], controller),
      ).rejects.toMatchObject({ name: 'AbortError' }),
    );
    await settle();
    controllers[0].abort();
    await cancelled[0];
    await settle();
    expect(onCapacityWait.mock.calls).toEqual([[true]]);
    controllers[1].abort();
    await cancelled[1];
    await settle();
    expect(onCapacityWait.mock.calls).toEqual([[true], [false]]);
  });

  it('等待者全部取消后，新请求接手试探时重新通知等待', async () => {
    let available = false;
    stubGateway(() => (available ? completion('译文') : noServers()));
    const onCapacityWait = vi.fn();
    const translator = await createTranslator({ onCapacityWait });
    const controller = new AbortController();
    const cancelled = expect(
      translate(translator, ['甲'], controller),
    ).rejects.toMatchObject({ name: 'AbortError' });
    await settle();
    controller.abort();
    await cancelled;
    onCapacityWait.mockClear();
    const result = translate(translator, ['乙']);
    await settle();
    expect(onCapacityWait.mock.calls).toEqual([[true]]);
    available = true;
    await nextProbe();
    await expect(result).resolves.toEqual(['译文']);
    expect(onCapacityWait.mock.calls).toEqual([[true], [false]]);
  });

  it('其他 500 仍只重试三次', async () => {
    stubGateway(() => new Response('CUDA out of memory', { status: 500 }));
    await expect(translate(await createTranslator())).rejects.toThrow(
      /重试次数过多.*CUDA out of memory/,
    );
    expect(chatCalls).toBe(3);
  });

  it('逐行降级时也会等待', async () => {
    stubGateway((call) => {
      if (call <= 3) return completion('只有一行');
      if (call === 4) return noServers();
      return completion(call === 5 ? '甲' : '乙');
    });
    const result = translate(await createTranslator(), ['あ', 'い']);
    await nextProbe();
    await expect(result).resolves.toEqual(['甲', '乙']);
    expect(chatCalls).toBe(6);
  });
});

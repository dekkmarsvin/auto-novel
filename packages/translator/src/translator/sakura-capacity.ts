import type { Logger } from '@/types';

import { isNoCapacityError } from './sakura-client';

/** 停机期间两次试探请求的间隔。 */
export const CAPACITY_RETRY_MS = 30_000;

/**
 * 共享网关没有 GPU 节点时暂停发送，由一个请求定时试探，恢复后放行其余请求。
 * 不设等待上限，只能由取消信号结束。
 * 退场条件：上游提供等价处理，或网关不再返回 `no servers to try`。
 */
export class SakuraCapacityGate {
  private outage?: Deferred;
  private announced = false;

  constructor(private readonly log: Logger) {}

  async run<T>(send: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    let probing = false;
    try {
      for (;;) {
        if (probing) await delay(CAPACITY_RETRY_MS, signal);
        else while (this.outage) await waitFor(this.outage.promise, signal);
        try {
          const result = await send();
          this.announceRecovery();
          return result;
        } catch (error) {
          if (!isNoCapacityError(error)) throw error;
          // 其他请求已在试探时，回到等待，不重复发送。
          if (probing || this.outage) continue;
          this.outage = createDeferred();
          probing = true;
          this.announceOutage();
        }
      }
    } finally {
      // 恢复、失败或取消都放行其他请求；仍无节点时由其中一个接手试探。
      if (probing) {
        const { resolve } = this.outage!;
        this.outage = undefined;
        resolve();
      }
    }
  }

  private announceOutage(): void {
    if (this.announced) return;
    this.announced = true;
    this.log(
      `服务暂无可用节点，每 ${CAPACITY_RETRY_MS / 1000} 秒重试一次，可随时停止翻译器`,
    );
  }

  private announceRecovery(): void {
    if (!this.announced) return;
    this.announced = false;
    this.log('服务已恢复，继续翻译');
  }
}

interface Deferred {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}

function createDeferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** 等待 promise；取消时以 `signal.reason` 结束并移除监听器。 */
function waitFor(promise: Promise<void>, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const abort = () => reject(signal!.reason);
    signal?.addEventListener('abort', abort, { once: true });
    void promise.then(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    });
  });
}

async function delay(ms: number, signal?: AbortSignal): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await waitFor(
      new Promise((resolve) => {
        timer = setTimeout(resolve, ms);
      }),
      signal,
    );
  } finally {
    clearTimeout(timer);
  }
}

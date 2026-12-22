import type { Logger } from '@/types';

import { isNoCapacityError } from './sakura-client';

/** 停机期间两次试探请求的间隔。 */
export const CAPACITY_RETRY_MS = 30_000;

/**
 * 共享网关没有 GPU 节点时暂停发送，由一个请求定时试探，试探成功后放行其余请求。
 * 不设等待上限，只能由取消信号结束。
 * 退场条件：上游提供等价处理，或网关不再返回 `no servers to try`。
 */
export class SakuraCapacityGate {
  private outage?: Outage;
  private announced = false;

  /** `onWait` 在开始有请求等待、不再有请求等待时各调用一次。 */
  constructor(
    private readonly log: Logger,
    private readonly onWait?: (waiting: boolean) => void,
  ) {}

  async run<T>(send: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    let probing = false;
    try {
      for (;;) {
        // 停机期间排队：true 表示接手试探，false 表示服务已恢复。
        while (!probing && this.outage) {
          if (this.outage.probing) probing = await this.waitTurn(signal);
          // 上一个试探者退出时没有等待者，由本请求接手。
          else {
            probing = this.outage.probing = true;
            this.onWait?.(true);
          }
        }
        if (probing) await this.waitProbeWindow(signal);
        try {
          const result = await send();
          if (probing) {
            probing = false;
            this.endOutage();
          }
          // 停机前发出的请求此时才成功，不能证明已有节点。
          if (!this.outage) this.announceRecovery();
          return result;
        } catch (error) {
          if (!isNoCapacityError(error)) throw error;
          // 其他请求已在试探时，回到队列，不重复发送。
          if (probing || this.outage) continue;
          this.outage = {
            waiters: new Set(),
            probing: true,
            nextProbeAt: Date.now() + CAPACITY_RETRY_MS,
          };
          probing = true;
          this.announceOutage();
          this.onWait?.(true);
        }
      }
    } finally {
      // 试探者取消或因其他错误退出时，只交给一个等待者；停机状态保留。
      if (probing) this.handOver();
    }
  }

  /** 在停机队列中等待；取消时移出队列。 */
  private waitTurn(signal?: AbortSignal): Promise<boolean> {
    const { waiters } = this.outage!;
    return abortable<boolean>(signal, (wake) => {
      waiters.add(wake);
      return () => waiters.delete(wake);
    });
  }

  /** 等到下一个试探时段并预约其后一个；换人接手也遵守同一间隔。 */
  private async waitProbeWindow(signal?: AbortSignal): Promise<void> {
    const outage = this.outage!;
    const remaining = outage.nextProbeAt - Date.now();
    // 限制范围，避免系统时钟跳变造成超长等待。
    await delay(Math.min(Math.max(remaining, 0), CAPACITY_RETRY_MS), signal);
    // 已取消的请求不会发出，不占用时段。
    signal?.throwIfAborted();
    outage.nextProbeAt = Date.now() + CAPACITY_RETRY_MS;
  }

  /** 唤醒最早的等待者接手试探；没有等待者则留给下一个请求。 */
  private handOver(): void {
    const outage = this.outage!;
    const [next] = outage.waiters;
    if (next) {
      outage.waiters.delete(next);
      next(true);
    } else {
      outage.probing = false;
      this.onWait?.(false);
    }
  }

  /** 试探成功：结束停机并放行全部等待者。 */
  private endOutage(): void {
    const { waiters } = this.outage!;
    this.outage = undefined;
    this.onWait?.(false);
    for (const wake of waiters) wake(false);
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

interface Outage {
  /** 按排队顺序保存；参数为 true 时接手试探。 */
  readonly waiters: Set<(probe: boolean) => void>;
  /** 是否已有请求担任试探者。 */
  probing: boolean;
  /** 最早可以发出下一次试探的时间戳。 */
  nextProbeAt: number;
}

/**
 * 可取消的等待。`register` 登记完成回调并返回撤销函数；
 * 取消时执行撤销函数、移除监听器，并以 `signal.reason` 结束。
 */
function abortable<T>(
  signal: AbortSignal | undefined,
  register: (resolve: (value: T) => void) => () => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const abort = () => {
      cancel();
      reject(signal!.reason);
    };
    signal?.addEventListener('abort', abort, { once: true });
    const cancel = register((value) => {
      signal?.removeEventListener('abort', abort);
      resolve(value);
    });
  });
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return abortable<void>(signal, (resolve) => {
    const timer = setTimeout(resolve, ms);
    return () => clearTimeout(timer);
  });
}

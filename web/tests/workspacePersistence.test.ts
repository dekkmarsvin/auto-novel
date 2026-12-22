import * as Vue from 'vue';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';

// The native audio keep-alive is unrelated to storage; both lazy and storage
// helpers remain production implementations so the old lifetime bug is observable.
vi.mock('../src/util', async (importOriginal) => {
  vi.stubGlobal('Audio', class {});
  return importOriginal();
});

import {
  useGptPipelineWorkspaceStore,
  useGptWorkspaceStore,
} from '../src/stores/useWorkspaceStore';
import type { WorkspaceLocks } from '../src/stores/workspaceLock';

class MemoryStorage implements Storage {
  private values = new Map<string, string>();
  get length() {
    return this.values.size;
  }
  key(index: number) {
    return [...this.values.keys()][index] ?? null;
  }
  getItem(key: string) {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.values.set(key, value);
  }
  removeItem(key: string) {
    this.values.delete(key);
  }
  clear() {
    this.values.clear();
  }
}

afterEach(() => vi.unstubAllGlobals());

describe('workspace persistence after leaving the first page', () => {
  it('shows a failed-save state instead of crashing when the browser denies storage access', async () => {
    const browser = new EventTarget();
    Object.defineProperty(browser, 'localStorage', {
      get() {
        throw new DOMException('Storage access denied', 'SecurityError');
      },
    });
    vi.stubGlobal('window', browser);
    vi.stubGlobal('navigator', {
      locks: {
        request: async (_name: string, action: () => unknown) => action(),
      },
    });
    vi.resetModules();
    const { useGptPipelineWorkspaceStore: useFreshStore } =
      await import('../src/stores/useWorkspaceStore');
    const page = Vue.effectScope();
    const store = page.run(() => useFreshStore())!;
    await store.initialized;
    expect(store.storageReady.value).toBe(true);
    expect(store.persistenceError.value).toBeTruthy();
    expect(await store.persisted()).toBe(false);
    page.stop();
  });

  it('keeps saving workers and receiving storage events after the page scope is disposed', async () => {
    const storage = new MemoryStorage();
    const browser = Object.assign(new EventTarget(), { localStorage: storage });
    vi.stubGlobal('window', browser);
    let pending = Promise.resolve();
    const locks: WorkspaceLocks = {
      request<T>(_name: string, action: () => T | Promise<T>) {
        const result = pending.then(action);
        pending = result.then(
          () => undefined,
          () => undefined,
        );
        return result;
      },
    };
    vi.stubGlobal('navigator', { locks });
    const worker = {
      id: 'saved',
      model: 'model',
      endpoint: 'https://chosen.test/v1',
      key: 'synthetic-key',
      concurrency: 2,
      profile: {
        id: 'gemini' as const,
        values: { reasoning_effort: 'minimal' },
      },
    };
    const saved = { workers: [worker], jobs: [], uncompletedJobs: [] };
    storage.setItem('workspace-gpt-pipeline', JSON.stringify(saved));
    const oldWorker = {
      id: 'legacy',
      endpoint: '',
      model: 'gpt-3.5',
      key: 'synthetic-old-key',
    };
    const original = JSON.stringify({
      workers: [oldWorker],
      jobs: [{ task: 'local/retained', createAt: 1 }],
      uncompletedJobs: [{ task: 'local/history', createAt: 2 }],
    });
    storage.setItem('workspace-gpt', original);
    const page = Vue.effectScope();
    const store = page.run(() => useGptPipelineWorkspaceStore())!;
    await store.initialized;
    const imported = {
      ...oldWorker,
      endpoint: 'https://api.openai.com',
      model: 'gpt-3.5-turbo',
      concurrency: 1,
      profile: 'openai',
    };
    const normalized = {
      ...worker,
      profile: 'gemini',
      reasoningEffort: 'minimal',
    };
    expect(store.ref.value.workers).toEqual([normalized, imported]);
    expect(useGptWorkspaceStore().ref.value.workers).toEqual([oldWorker]);
    page.stop();

    store.addWorker({
      ...store.ref.value.workers[0],
      id: 'added-after-navigation',
    });
    expect(await store.persisted()).toBe(true);
    expect(
      JSON.parse(storage.getItem('workspace-gpt-pipeline')!).workers,
    ).toEqual([
      normalized,
      imported,
      { ...normalized, id: 'added-after-navigation' },
    ]);
    const remote = { ...saved, workers: [{ ...worker, concurrency: 3 }] };
    const raw = JSON.stringify(remote);
    storage.setItem('workspace-gpt-pipeline', raw);
    const event = new Event('storage');
    Object.defineProperties(event, {
      key: { value: 'workspace-gpt-pipeline' },
      storageArea: { value: storage },
      newValue: { value: raw },
    });
    browser.dispatchEvent(event);
    await Vue.nextTick();
    await locks.request('barrier', () => undefined);
    expect(useGptPipelineWorkspaceStore()).toBe(store);
    expect(store.ref.value).toEqual({
      ...remote,
      workers: [{ ...normalized, concurrency: 3 }],
    });
    expect(storage.getItem('workspace-gpt-pipeline')).toBe(raw);
    store.ref.value.workers[0].concurrency = 4;
    expect(await store.persisted()).toBe(true);
    expect(
      JSON.parse(storage.getItem('workspace-gpt-pipeline')!).workers[0],
    ).toEqual({
      ...normalized,
      concurrency: 4,
    });
    expect(storage.getItem('workspace-gpt')).toBe(original);
  });
});

describe('旧浏览器数据保留', () => {
  /** 每个用例使用独立的浏览器存储和全新的全局 store。 */
  async function freshStores(initial: Record<string, unknown>) {
    const storage = new MemoryStorage();
    for (const [key, value] of Object.entries(initial))
      storage.setItem(key, JSON.stringify(value));
    vi.stubGlobal(
      'window',
      Object.assign(new EventTarget(), { localStorage: storage }),
    );
    vi.stubGlobal('navigator', {
      locks: {
        request: async (_name: string, action: () => unknown) => action(),
      },
    });
    vi.resetModules();
    const { useWorkspaceStore } =
      await import('../src/stores/useWorkspaceStore');
    const read = (key: string) => JSON.parse(storage.getItem(key)!);
    return { storage, useWorkspaceStore, read };
  }
  const gptWorker = (id: string) => ({
    id,
    endpoint: 'https://synthetic.test/v1',
    model: 'model',
    key: `synthetic-${id}`,
    concurrency: 1,
  });

  it.each([
    ['gpt', 'workspace-gpt'],
    ['sakura', 'workspace-sakura'],
    ['gpt-pipeline', 'workspace-gpt-pipeline'],
  ] as const)('旧历史记录在任务增删后仍保留（%s）', async (type, key) => {
    const uncompletedJobs = [{ task: 'local/history', createAt: 2 }];
    const { useWorkspaceStore, read } = await freshStores({
      [key]: { workers: [], jobs: [], uncompletedJobs },
    });
    const store = useWorkspaceStore(type);
    await store.initialized;
    const save = async () => {
      await Vue.nextTick();
      expect(await store.persisted()).toBe(true);
    };

    store.addJob({ task: 'local/new', description: '新任务', createAt: 3 });
    await save();
    expect(read(key).jobs).toHaveLength(1);
    expect(read(key).uncompletedJobs).toStrictEqual(uncompletedJobs);

    store.deleteJob('local/new');
    await save();
    expect(read(key).jobs).toEqual([]);
    expect(read(key).uncompletedJobs).toStrictEqual(uncompletedJobs);
  });

  it('不会执行 upstream 的 GPT 合并迁移', async () => {
    const pipeline = { workers: [gptWorker('pipeline')], jobs: [] };
    const legacy = { workers: [gptWorker('legacy')], jobs: [] };
    const { storage, useWorkspaceStore, read } = await freshStores({
      'workspace-gpt-pipeline': pipeline,
      'workspace-gpt': legacy,
    });
    const store = useWorkspaceStore('gpt');
    store.addJob({ task: 'local/new', description: '新任务', createAt: 3 });
    await Vue.nextTick();
    expect(read('workspace-gpt').jobs).toHaveLength(1);
    expect(read('workspace-gpt').workers).toEqual(legacy.workers);
    expect(read('workspace-gpt')).not.toHaveProperty('version');
    expect(storage.getItem('workspace-gpt-pipeline')).toBe(
      JSON.stringify(pipeline),
    );
  });

  it('更新翻译器时原位保存，名字缺失或重复则不写入', async () => {
    const key = 'workspace-gpt-pipeline';
    const { storage, useWorkspaceStore, read } = await freshStores({
      [key]: { workers: [gptWorker('a'), gptWorker('b')], jobs: [] },
    });
    const store = useWorkspaceStore('gpt-pipeline');
    await store.initialized;
    const saved = storage.getItem(key);
    expect(store.updateWorker('missing', gptWorker('c'))).toBe(false);
    expect(store.updateWorker('a', gptWorker('b'))).toBe(false);
    expect(await store.persisted()).toBe(true);
    expect(storage.getItem(key)).toBe(saved);

    expect(store.updateWorker('a', gptWorker('renamed'))).toBe(true);
    expect(await store.persisted()).toBe(true);
    expect(read(key).workers).toEqual([gptWorker('renamed'), gptWorker('b')]);
  });
});

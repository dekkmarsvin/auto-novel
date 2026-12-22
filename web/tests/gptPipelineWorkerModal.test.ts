import { setupBindings } from './sfcSetup';
import * as Vue from 'vue';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { Toast } from '@novelia/web-kit';
import type { GptPipelineWorker } from '../src/model/Translator';
// Compile before a case installs its mutable worker store, so a cold import
// cannot outlive that case's timeout and resume against the next case's store.
import Modal from '../src/pages/workspace/worker/GptWorkerDialog.vue';

const boundary = vi.hoisted(() => ({
  store: vi.fn(),
}));
vi.mock('../src/stores', () => ({
  useGptPipelineWorkspaceStore: boundary.store,
}));
vi.mock('@novelia/web-kit', () => ({
  XDialog: {},
  XSelect: {},
  Toast: {
    success: vi.fn(),
    warning: vi.fn(),
    promise: (value: Promise<unknown>) => value.catch(() => undefined),
  },
}));
vi.mock('naive-ui', () => ({}));
// Exercise the current registry without requiring a prebuilt translator dist.

const renderer = Vue.createRenderer<object, object>({
  createElement: () => ({}),
  createText: () => ({}),
  createComment: () => ({}),
  setText() {},
  setElementText() {},
  patchProp() {},
  insert() {},
  remove() {},
  parentNode: () => null,
  nextSibling: () => null,
});
const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  vi.clearAllMocks();
});

interface Controls {
  formValue: Vue.Ref<{
    id: string;
    endpoint: string;
    key: string;
    profileId: string;
    reasoningEffort: string;
  }>;
  keyText: Vue.Ref<string>;
  modelText: Vue.Ref<string>;
  generatedWorkers: Vue.ComputedRef<
    { uid: string; id: string; model: string; key: string }[]
  >;
  workerNames: Record<string, string>;
  workerConcurrencies: Record<string, number>;
  currentProfile: Vue.ComputedRef<{ efforts: string[] }>;
  effortOptions: Vue.ComputedRef<{ label: string; value: string }[]>;
  onProfileChange(id: string): void;
  onEndpointInput(value: string): void;
  submit(): Promise<void>;
  submitAndContinue(): Promise<void>;
}

async function modal(
  worker?: GptPipelineWorker,
  existing: GptPipelineWorker[] = [],
  initialized = Promise.resolve(),
) {
  const props = Vue.reactive({ show: true, worker });
  const records = Vue.ref({
    workers: worker ? [structuredClone(worker)] : structuredClone(existing),
  });
  const persisted = vi.fn().mockResolvedValue(true);
  const emit = vi.fn();
  boundary.store.mockReturnValue({
    ref: records,
    initialized,
    persistenceError: Vue.ref<string>(),
    persisted,
    addWorker(value: GptPipelineWorker) {
      records.value.workers.push(value);
    },
    updateWorker(oldId: string, value: GptPipelineWorker) {
      const { workers } = records.value;
      const index = workers.findIndex((w) => w.id === oldId);
      if (index < 0 || workers.some((w, i) => i !== index && w.id === value.id))
        return false;
      workers[index] = value;
      return true;
    },
  });
  let controls!: Controls;
  const form = Vue.defineComponent({
    setup(_props, { expose }) {
      // Only Nuxt UI's field validation boundary is stubbed; submit and store
      // writes execute the production SFC, including its reactive prop watcher.
      expose({
        validate: () => Promise.resolve(true),
      });
      return () => null;
    },
  });
  const app = renderer.createApp({
    setup() {
      controls = setupBindings<Controls>(Modal, props, { expose() {}, emit });
      return () => Vue.h(form, { ref: 'form' });
    },
  });
  app.provide(Vue.ssrContextKey, {});
  app.mount({});
  cleanups.push(() => app.unmount());
  await Vue.nextTick();
  return { controls, records, props, persisted, emit };
}

const storedWorker = (
  overrides: Partial<GptPipelineWorker> = {},
): GptPipelineWorker => ({
  id: 'saved-worker',
  endpoint: 'https://custom-provider.test/openai/v1',
  model: 'saved-model',
  key: 'synthetic-existing-provider-key',
  concurrency: 2,
  ...overrides,
});

describe('GPT worker profile compatibility', () => {
  it('waits for store initialization before applying or confirming an edit', async () => {
    let initialize!: () => void;
    const initialized = new Promise<void>((resolve) => {
      initialize = resolve;
    });
    const worker = storedWorker();
    const { controls, records, persisted } = await modal(
      worker,
      [],
      initialized,
    );
    controls.formValue.value.key = 'synthetic-edited-key';
    const submit = controls.submit();
    await Vue.nextTick();
    expect(records.value.workers[0]).toEqual(worker);
    expect(persisted).not.toHaveBeenCalled();
    initialize();
    await submit;
    expect(records.value.workers[0].key).toBe('synthetic-edited-key');
    expect(persisted).toHaveBeenCalledOnce();
  });

  it('shares one pending save between native-form and footer actions', async () => {
    const { controls, persisted, emit, records } = await modal();
    controls.modelText.value = 'new-model';
    controls.keyText.value = 'synthetic-key';
    let finish!: (value: boolean) => void;
    persisted.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    const submit = controls.submit();
    await vi.waitFor(() => expect(persisted).toHaveBeenCalledOnce());
    await controls.submitAndContinue();
    await controls.submit();
    expect(records.value.workers).toHaveLength(1);
    expect(persisted).toHaveBeenCalledOnce();
    expect(emit).not.toHaveBeenCalled();
    expect(Toast.success).not.toHaveBeenCalled();
    finish(true);
    await submit;
    expect(Toast.success).toHaveBeenCalledOnce();
    expect(emit).toHaveBeenCalledExactlyOnceWith('update:show', false);
  });

  it('keeps the modal open and does not report success when saving is rejected', async () => {
    const { controls, persisted, emit } = await modal(storedWorker());
    controls.formValue.value.key = 'synthetic-edited-key';
    persisted.mockResolvedValue(false);
    await controls.submit();
    expect(persisted).toHaveBeenCalledOnce();
    expect(Toast.success).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  it.each(['submit', 'submitAndContinue'] as const)(
    'does not report batch creation success before %s persistence is confirmed',
    async (action) => {
      const { controls, persisted, emit } = await modal();
      controls.keyText.value = 'synthetic-new-key';
      controls.modelText.value = 'new-model';
      persisted.mockResolvedValue(false);
      await controls[action]();
      expect(persisted).toHaveBeenCalledOnce();
      expect(Toast.success).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    },
  );

  it('rejects an edit when another tab has removed the worker', async () => {
    const { controls, records, persisted } = await modal(storedWorker());
    records.value.workers = [];
    await controls.submit();
    expect(records.value.workers).toEqual([]);
    expect(persisted).not.toHaveBeenCalled();
    expect(Toast.success).not.toHaveBeenCalled();
    expect(Toast.warning).toHaveBeenCalledWith(
      '翻译器已被其他标签页移除，请重新打开设置',
    );
  });

  it('保存时名字已被占用则提示并保留草稿', async () => {
    const worker = storedWorker();
    const { controls, records, persisted, emit } = await modal(worker);
    records.value.workers.push(storedWorker({ id: 'taken' }));
    controls.formValue.value.id = 'taken';
    controls.formValue.value.key = 'synthetic-local-draft';
    await controls.submit();
    expect(Toast.warning).toHaveBeenCalledExactlyOnceWith(
      '翻译器已不存在或名字重复，请重新确认',
    );
    expect(records.value.workers[0]).toEqual(worker);
    expect(persisted).not.toHaveBeenCalled();
    expect(Toast.success).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
    expect(controls.formValue.value).toMatchObject({
      id: 'taken',
      key: 'synthetic-local-draft',
    });
  });

  it('repairs an invalid profile only in the draft until the user saves', async () => {
    const worker = storedWorker({
      profile: 'gemini',
      reasoningEffort: 'invalid' as never,
    });
    const { controls, records, persisted } = await modal(worker);
    expect(controls.formValue.value.profileId).toBe('gemini');
    expect(controls.formValue.value.reasoningEffort).toBe('default');
    expect(records.value.workers[0]).toEqual(worker);
    expect(persisted).not.toHaveBeenCalled();
    expect(Toast.warning).toHaveBeenCalledWith(
      '已保存的模型配置参数无效，已恢复默认参数，请确认后保存',
    );
  });

  it('keeps an existing unprofiled worker on Chat Completions and its own endpoint when changing protocol', async () => {
    const worker = storedWorker();
    const { controls, records } = await modal(worker);
    expect(controls.formValue.value.profileId).toBe('openai');

    for (const id of ['anthropic', 'gemini', 'openai-responses']) {
      controls.onProfileChange(id);
      expect(controls.formValue.value.endpoint).toBe(worker.endpoint);
      expect(controls.formValue.value.key).toBe(worker.key);
    }
    // Editing the draft must not update the stored worker before submission.
    expect(records.value.workers[0]).toEqual(worker);
    await controls.submit();
    expect(records.value.workers[0]).toEqual({
      ...worker,
      profile: 'openai-responses',
    });
  });

  it('preserves saved Gemini values and endpoint when reopening the form for another worker', async () => {
    const worker = storedWorker({
      // Older saved workers can contain values outside the current picker.
      profile: 'gemini',
      reasoningEffort: 'minimal',
    });
    const { controls, props, records } = await modal(worker);
    const field = controls.currentProfile.value;
    expect(controls.effortOptions.value).toContainEqual({
      label: 'minimal',
      value: 'minimal',
    });
    expect(field.efforts.some((option) => option === 'minimal')).toBe(false);
    expect(controls.formValue.value.reasoningEffort).toBe('minimal');
    await controls.submit();
    expect(records.value.workers[0]).toEqual(worker);

    const other = storedWorker({
      id: 'other-worker',
      endpoint: 'https://second-provider.test/v1',
      key: 'synthetic-second-provider-key',
      // Older saved workers can contain values outside the current picker.
      profile: 'gemini',
      reasoningEffort: 'none',
    });
    records.value.workers.push(other);
    props.show = false;
    await Vue.nextTick();
    props.worker = other;
    props.show = true;
    await Vue.nextTick();
    expect(controls.formValue.value.reasoningEffort).toBe('none');
    expect(controls.effortOptions.value).toContainEqual({
      label: 'none',
      value: 'none',
    });
    expect(field.efforts.some((option) => option === 'none')).toBe(false);
    await controls.submit();
    expect(records.value.workers[1]).toEqual(other);
    controls.onProfileChange('anthropic');
    await controls.submit();
    expect(records.value.workers[1]).toMatchObject({
      endpoint: other.endpoint,
      key: other.key,
      profile: 'anthropic',
    });
    expect(records.value.workers[0]).toEqual(worker);
  });

  it('auto-fills only a pristine new endpoint and never reroutes entered keys or a custom endpoint', async () => {
    const { controls, records } = await modal();
    expect(controls.formValue.value.profileId).toBe('deepseek');
    controls.onProfileChange('gemini');
    expect(controls.formValue.value.endpoint).toBe(
      'https://generativelanguage.googleapis.com/v1beta/openai',
    );
    controls.keyText.value = 'synthetic-new-provider-key';
    controls.onProfileChange('anthropic');
    expect(controls.formValue.value.endpoint).toBe(
      'https://generativelanguage.googleapis.com/v1beta/openai',
    );
    controls.onEndpointInput('https://chosen-provider.test/v1');
    controls.keyText.value = '';
    controls.onProfileChange('openai-responses');
    expect(controls.formValue.value.endpoint).toBe(
      'https://chosen-provider.test/v1',
    );
    controls.keyText.value = 'synthetic-chosen-provider-key';
    controls.modelText.value = 'chosen-model';
    await controls.submit();
    expect(records.value.workers).toEqual([
      {
        id: 'chosen-model',
        model: 'chosen-model',
        endpoint: 'https://chosen-provider.test/v1',
        key: 'synthetic-chosen-provider-key',
        concurrency: 1,
        profile: 'openai-responses',
      },
    ]);
  });
});

describe('batch GPT worker creation', () => {
  it('keeps edited names and concurrency attached to the same model and key when the preview changes', async () => {
    const existing = storedWorker({ id: 'model-a' });
    const { controls, records } = await modal(undefined, [existing]);
    controls.modelText.value = 'model-a\nmodel-b';
    controls.keyText.value = 'synthetic-one\nsynthetic-two';
    await Vue.nextTick();
    expect(controls.generatedWorkers.value.map((worker) => worker.id)).toEqual([
      'model-a (2)',
      'model-a (3)',
      'model-b',
      'model-b (2)',
    ]);
    const target = controls.generatedWorkers.value.find(
      (worker) => worker.model === 'model-a' && worker.key === 'synthetic-two',
    )!;
    controls.workerNames[target.uid] = ' Preferred model ';
    controls.workerConcurrencies[target.uid] = 7;

    controls.keyText.value = 'synthetic-two\nsynthetic-one';
    controls.modelText.value = 'model-a';
    await Vue.nextTick();
    await controls.submit();
    expect(records.value.workers).toEqual([
      existing,
      {
        id: 'Preferred model',
        model: 'model-a',
        key: 'synthetic-two',
        endpoint: 'https://api.deepseek.com',
        concurrency: 7,
        profile: 'deepseek',
      },
      {
        id: 'model-a (3)',
        model: 'model-a',
        key: 'synthetic-one',
        endpoint: 'https://api.deepseek.com',
        concurrency: 1,
        profile: 'deepseek',
      },
    ]);
  });

  it.each([
    [[' ', 'valid'], '翻译器名字不能为空'],
    [['duplicate', 'duplicate'], '翻译器名字「duplicate」重复'],
    [['saved-worker', 'valid'], '翻译器「saved-worker」已存在'],
  ] as const)(
    'rejects invalid batch names %j before any store writes',
    async (names, warning) => {
      const existing = storedWorker();
      const { controls, records } = await modal(undefined, [existing]);
      controls.modelText.value = 'model-a';
      controls.keyText.value = 'synthetic-one\nsynthetic-two';
      await Vue.nextTick();
      controls.generatedWorkers.value.forEach((worker, index) => {
        controls.workerNames[worker.uid] = names[index];
      });
      await controls.submit();
      expect(Toast.warning).toHaveBeenCalledWith(warning);
      expect(records.value.workers).toEqual([existing]);
    },
  );
});

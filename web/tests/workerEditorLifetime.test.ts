// @vitest-environment jsdom
import { mount } from '@vue/test-utils';
import { defineComponent, nextTick, ref } from 'vue';
import { expect, it, vi } from 'vite-plus/test';
import Section from '../src/pages/workspace/worker/WorkerSection.vue';

const workers = ref({
  workers: [
    { id: 'original', model: 'm', endpoint: '', key: '', concurrency: 1 },
  ],
});
// GPT 翻译器只在 gpt-pipeline 中；读错工作区时列表为空，下面找不到编辑按钮。
vi.mock('@/stores', () => ({
  useWorkspaceStore: (id: string) => ({
    ref: id === 'gpt-pipeline' ? workers : ref({ workers: [] }),
  }),
}));

it('retains the open editor when another tab replaces and renames the worker row', async () => {
  const editor = defineComponent({
    props: { show: Boolean, worker: Object },
    setup: () => ({ draft: ref('') }),
    template: '<input v-if="show" v-model="draft">',
  });
  const wrapper = mount(Section, {
    props: {
      translatorId: 'gpt',
      workerStates: new Map(),
      workerErrors: new Map(),
      clearTranslationCache: async () => {},
    },
    global: {
      stubs: {
        VueDraggable: { template: '<ul><slot/></ul>' },
        WorkspaceActionButton: {
          props: ['label'],
          emits: ['action'],
          template: `<button @click="$emit('action')">{{ label }}</button>`,
        },
        GptWorkerDialog: editor,
        SakuraWorkerDialog: true,
        XConfirmDialog: true,
        UDropdownMenu: true,
      },
    },
  });
  try {
    const edit = wrapper
      .findAll('button')
      .find((button) => button.text() === '设置');
    expect(edit).toBeDefined();
    await edit!.trigger('click');
    await wrapper.get('input').setValue('unsaved');
    workers.value.workers = [{ ...workers.value.workers[0], id: 'renamed' }];
    await nextTick();
    expect(wrapper.text()).toContain('renamed');
    expect(wrapper.get('input').element.value).toBe('unsaved');
    expect(wrapper.getComponent(editor).props('worker')?.id).toBe('original');
  } finally {
    wrapper.unmount();
  }
});

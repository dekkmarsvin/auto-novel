// @vitest-environment jsdom
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { reactive, ref } from 'vue';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import Section from '../src/pages/workspace/worker/WorkerSection.vue';

enableAutoUnmount(afterEach);

vi.mock('@/stores', () => ({
  useWorkspaceStore: () => ({
    ref: ref({
      workers: ['甲', '乙'].map((id) => ({
        id,
        endpoint: 'https://sakura.test',
      })),
    }),
  }),
}));

it('只在等待节点的翻译器卡片上显示等待状态', async () => {
  const states = reactive(
    new Map([
      ['甲', { running: true, waiting: true }],
      ['乙', { running: true, waiting: false }],
    ]),
  );
  const wrapper = mount(Section, {
    props: {
      translatorId: 'sakura',
      workerStates: states,
      clearTranslationCache: async () => {},
    },
    global: {
      stubs: {
        VueDraggable: { template: '<ul><slot/></ul>' },
        WorkspaceActionButton: true,
        GptWorkerDialog: true,
        SakuraWorkerDialog: true,
        XConfirmDialog: true,
        UDropdownMenu: true,
      },
    },
  });
  const statuses = () =>
    wrapper
      .findAll('li')
      .map((card) => card.text().match(/等待节点|已启动/g) ?? []);

  expect(statuses()).toEqual([['等待节点'], ['已启动']]);
  states.get('甲')!.waiting = false;
  await wrapper.vm.$nextTick();
  expect(statuses()).toEqual([['已启动'], ['已启动']]);
  states.set('甲', { running: false, waiting: false });
  await wrapper.vm.$nextTick();
  expect(statuses()).toEqual([[], ['已启动']]);
});

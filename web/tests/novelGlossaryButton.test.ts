// @vitest-environment jsdom
import { mount } from '@vue/test-utils';
import { defineComponent, nextTick } from 'vue';
import { describe, expect, it, vi } from 'vite-plus/test';
import Button from '../src/pages/novel/components/NovelGlossaryButton.vue';
import { GenericNovelId } from '../src/model/Common';

const Slide = defineComponent({
  props: { open: Boolean },
  emits: ['update:open', 'after:enter'],
  template: '<aside v-if="open"><slot name="body"/></aside>',
});
const confirmLeave = vi.fn<() => boolean | Promise<boolean>>();
const Editor = defineComponent({
  props: { themeGlossaryId: String },
  emits: ['update:themeGlossaryId', 'glossary-change'],
  setup(_, { expose }) {
    expose({ confirmLeave });
  },
  template: '<input>',
});

describe('novel glossary drawer', () => {
  it.each([GenericNovelId.web('syosetu', 'n1'), GenericNovelId.wenku('w1')])(
    'keeps pending input when closing is cancelled, and forwards the saved binding and count',
    async (gnid) => {
      const wrapper = mount(Button, {
        props: { gnid, glossary: { 猫: '貓' }, themeGlossaryId: 'shared' },
        global: {
          stubs: {
            Button: { template: '<button><slot/></button>' },
            Slideover: Slide,
            NovelGlossaryEditor: Editor,
          },
        },
      });
      try {
        await wrapper.get('button').trigger('click');
        const slide = wrapper.getComponent(Slide);
        expect(wrapper.findComponent(Editor).exists()).toBe(false);
        slide.vm.$emit('after:enter');
        await nextTick();
        const editor = wrapper.getComponent(Editor);
        expect(editor.props('themeGlossaryId')).toBe('shared');
        await editor.get('input').setValue('草稿');
        confirmLeave.mockResolvedValueOnce(false);
        slide.vm.$emit('update:open', false);
        await vi.waitFor(() => expect(confirmLeave).toHaveBeenCalled());
        expect(editor.get('input').element.value).toBe('草稿');
        editor.vm.$emit('update:themeGlossaryId', undefined);
        editor.vm.$emit('glossary-change', 2);
        await nextTick();
        expect(wrapper.emitted('update:themeGlossaryId')).toEqual([
          [undefined],
        ]);
        expect(wrapper.get('button').text()).toContain('[2]');
        confirmLeave.mockResolvedValueOnce(true);
        slide.vm.$emit('update:open', false);
        await vi.waitFor(() =>
          expect(wrapper.findComponent(Editor).exists()).toBe(false),
        );
      } finally {
        wrapper.unmount();
        confirmLeave.mockReset();
      }
    },
  );
});

import type { Component } from 'vue';

/** Test renderers use the compiled setup bindings that Vue passes to the template. */
export function setupBindings<T extends object = Record<string, unknown>>(
  component: Component,
  props: unknown,
  context: unknown,
) {
  const sfc = component as {
    setup?: (props: unknown, context: unknown) => Record<string, unknown>;
  };
  if (!sfc.setup) throw new Error('Expected a compiled Vue setup function');
  return sfc.setup(props, context) as T;
}

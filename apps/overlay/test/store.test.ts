import { beforeEach, describe, expect, it } from 'vitest';
import { EMPTY_VM, useVmStore } from '../src/renderer/lib/store.js';
import { SCENARIOS } from '../src/renderer/lib/scenarios.js';
import type { OverlayViewModel } from '@arena-brain/shared';

describe('vm store hydration', () => {
  beforeEach(() => {
    useVmStore.setState({ vm: EMPTY_VM });
  });

  it('starts with the empty view-model', () => {
    const vm = useVmStore.getState().vm;
    expect(vm).toBe(EMPTY_VM);
    expect(vm.phase).toBe('UNKNOWN');
    expect(vm.status.liveClient).toBe('waiting');
    expect(vm.offerPanel).toBeNull();
  });

  it('hydrates wholesale, replacing the vm reference', () => {
    const scenario = SCENARIOS.find((s) => s.label === 'Augment offer R5');
    expect(scenario).toBeDefined();
    const next = scenario!.vm;

    useVmStore.getState().hydrate(next);

    const vm = useVmStore.getState().vm;
    expect(vm).toBe(next);
    expect(vm.phase).toBe('SHOP');
    expect(vm.offerPanel?.options).toHaveLength(3);
  });

  it('does not mutate the previous vm on hydrate', () => {
    const first: OverlayViewModel = { ...EMPTY_VM, toasts: ['a'] };
    useVmStore.getState().hydrate(first);
    const snapshot = JSON.stringify(first);

    const second: OverlayViewModel = { ...EMPTY_VM, phase: 'COMBAT', toasts: ['b'] };
    useVmStore.getState().hydrate(second);

    expect(JSON.stringify(first)).toBe(snapshot);
    expect(useVmStore.getState().vm).toBe(second);
  });

  it('notifies subscribers exactly once per hydrate', () => {
    let calls = 0;
    const unsubscribe = useVmStore.subscribe(() => {
      calls += 1;
    });
    const scenario = SCENARIOS[0]!;
    useVmStore.getState().hydrate(scenario.vm);
    unsubscribe();
    expect(calls).toBe(1);
  });
});

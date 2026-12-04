import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TradingPlaybook } from '../../contracts/types';

const mocks = vi.hoisted(() => ({ getTradingPlaybook: vi.fn() }));
vi.mock('../../contracts/api', async (original) => ({ ...await original<typeof import('../../contracts/api')>(), api: mocks }));
// Capture the hook's state without mounting React: useState returns its initial value, useEffect runs synchronously.
const hookState = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock('react', async (original) => ({
  ...await original<typeof import('react')>(),
  useState: (init: unknown) => { const v = typeof init === 'function' ? (init as () => unknown)() : init; hookState.value = v; return [v, (next: unknown) => { hookState.value = next; }]; },
  useEffect: (fn: () => void) => { fn(); },
}));

const pb = (patch: Partial<TradingPlaybook>): TradingPlaybook => ({
  enabled: true, name: '', chart_platform: '', primary_symbols: [], core_logic: '', review_focus: '',
  custom_setup_tags: ['趋势回调'], custom_mistake_tags: ['提前离场'], ...patch,
});
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('playbook tag pools for review editors', () => {
  beforeEach(() => { vi.resetModules(); vi.clearAllMocks(); });
  afterEach(() => { hookState.value = undefined; });

  it('merges defaults, playbook tags and selected tags without duplicates', async () => {
    const { mergeTagOptions } = await import('./playbookTags');
    expect(mergeTagOptions(['A', 'B'], ['B', 'C'], ['D', 'A'])).toEqual(['A', 'B', 'C', 'D']);
  });

  it('loads custom tags from an enabled playbook and caches them until invalidated', async () => {
    mocks.getTradingPlaybook.mockResolvedValue(pb({}));
    const tags = await import('./playbookTags');
    tags.usePlaybookTags();
    await flush();
    expect(hookState.value).toEqual({ setups: ['趋势回调'], mistakes: ['提前离场'], failed: false });
    expect(tags.usePlaybookTags()).toEqual({ setups: ['趋势回调'], mistakes: ['提前离场'], failed: false });
    expect(mocks.getTradingPlaybook).toHaveBeenCalledTimes(1);
    tags.invalidatePlaybookTags();
    tags.usePlaybookTags();
    await flush();
    expect(mocks.getTradingPlaybook).toHaveBeenCalledTimes(2);
  });

  it('offers no custom tags when the playbook is disabled, and falls back to defaults on failure', async () => {
    mocks.getTradingPlaybook.mockResolvedValueOnce(pb({ enabled: false }));
    let tags = await import('./playbookTags');
    tags.usePlaybookTags();
    await flush();
    expect(hookState.value).toEqual({ setups: [], mistakes: [], failed: false });

    vi.resetModules();
    mocks.getTradingPlaybook.mockRejectedValueOnce(new Error('offline'));
    tags = await import('./playbookTags');
    tags.usePlaybookTags();
    await flush();
    expect(hookState.value).toEqual({ setups: [], mistakes: [], failed: true });
  });
});

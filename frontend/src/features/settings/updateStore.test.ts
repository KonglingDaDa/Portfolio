import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import type { UpdateStatus } from '../../contracts/types';
import type { UpdateSnapshot, HandoverPhase } from './updateStore';
const mocks = vi.hoisted(() => ({ getUpdateStatus: vi.fn(), getHealth: vi.fn() }));
vi.mock('../../contracts/api', async (original) => ({ ...await original<typeof import('../../contracts/api')>(), api: mocks }));
// Read the external store snapshot without mounting a React UI. The store's state,
// request revisions and publication logic remain real.
vi.mock('react', async (original) => ({ ...await original<typeof import('react')>(), useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get() }));
const status = (patch: Partial<UpdateStatus> = {}): UpdateStatus => ({
  current_version: 'v0.1.0', instance_id: 'engine-a', platform: 'linux', arch: 'amd64', can_self_update: true,
  state: 'IDLE', config: { repo_url: '', check_interval_hours: 0, auto_download: false, auto_apply_idle: false, has_token: false },
  last_checked_at: null, downloaded_bytes: 0, total_bytes: 0, last_outcome: { kind: 'NONE' },
  available: { version: 'v0.2.0', published_at: '', notes: '', asset_name: '', size_bytes: 1, sha256: '', signature_verified: true, self_check_passed: true }, ...patch,
});
const snapshot = (patch: Partial<UpdateSnapshot> = {}): UpdateSnapshot => ({ status: status(), loaded: true, error: null, unsupported: false, handover: null, reloadSuggested: false, ...patch });
beforeEach(() => { vi.resetModules(); vi.clearAllMocks(); vi.stubGlobal('window', globalThis); });
afterEach(() => { vi.unstubAllGlobals(); });
it.each([['READY_TO_RESTART', 'ready'], ['AVAILABLE', 'available']] as const)('maps %s to sidebar %s', async (state, kind) => {
  const store = await import('./updateStore');
  expect(store.updateBadge(snapshot({ status: status({ state }) }))).toEqual({ kind, version: 'v0.2.0' });
});
it.each(['waiting', 'online'] as HandoverPhase[])('prioritizes handover %s', async (phase) => {
  const store = await import('./updateStore');
  expect(store.updateBadge(snapshot({ handover: { phase, targetVersion: 'v0.2.0', oldInstanceId: 'engine-a', startedAt: 0, elapsedMs: 0, observed: 'old', onlineVersion: null } }))).toEqual({ kind: 'restarting', version: 'v0.2.0' });
});
it.each([{ error: 'network failed' }, { unsupported: true }, { status: null }, { status: status({ state: 'ERROR' }) }])('has no badge when unavailable: %j', async (patch) => {
  expect((await import('./updateStore')).updateBadge(snapshot(patch))).toBeNull();
});
it('suggests reload only after instance and version both change, then latches it', async () => {
  const store = await import('./updateStore');
  store.publishUpdateStatus(status());
  store.publishUpdateStatus(status({ instance_id: 'engine-b' }));
  expect(store.useUpdateSnapshot().reloadSuggested).toBe(false);
  store.publishUpdateStatus(status({ instance_id: 'engine-a', current_version: 'v0.2.0' }));
  expect(store.useUpdateSnapshot().reloadSuggested).toBe(false);
  store.publishUpdateStatus(status({ instance_id: 'engine-b', current_version: 'v0.2.0' }));
  expect(store.useUpdateSnapshot().reloadSuggested).toBe(true);
  store.publishUpdateStatus(status());
  expect(store.useUpdateSnapshot().reloadSuggested).toBe(true);
});
it('deduplicates a pending GET and rejects its stale result after a mutation publishes', async () => {
  const store = await import('./updateStore');
  let resolve!: (value: UpdateStatus) => void;
  mocks.getUpdateStatus.mockReturnValue(new Promise<UpdateStatus>((done) => { resolve = done; }));
  const first = store.refreshUpdateStatus();
  expect(store.refreshUpdateStatus()).toBe(first);
  expect(mocks.getUpdateStatus).toHaveBeenCalledTimes(1);
  const latest = status({ state: 'READY_TO_RESTART' });
  store.publishUpdateStatus(latest);
  resolve(status({ state: 'IDLE' }));
  expect(await first).toBe(latest);
  expect(store.useUpdateSnapshot().status).toBe(latest);
});
it('surfaces request failures and clears them on the next successful publication', async () => {
  const store = await import('./updateStore');
  mocks.getUpdateStatus.mockRejectedValueOnce(new Error('offline'));
  expect(await store.refreshUpdateStatus()).toBeNull();
  expect(store.useUpdateSnapshot().error).toBe('offline');
  store.publishUpdateStatus(status());
  expect(store.useUpdateSnapshot().error).toBeNull();
});

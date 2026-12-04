import { useEffect, useState } from 'react';
import { api } from '../../contracts/api';

/* Custom Setup / Mistake tag pools from 「我的交易系统」, offered as one-click tags in review editors. */

export interface PlaybookTags { setups: string[]; mistakes: string[]; failed: boolean }

const EMPTY: PlaybookTags = { setups: [], mistakes: [], failed: false };
let cached: PlaybookTags | null = null;
let inflight: Promise<PlaybookTags> | null = null;

/** Disabled playbooks contribute no tags; a failed read reports `failed` so callers can say defaults are shown. */
function load(): Promise<PlaybookTags> {
  inflight ??= api.getTradingPlaybook().then(
    (p) => (cached = p.enabled ? { setups: [...p.custom_setup_tags], mistakes: [...p.custom_mistake_tags], failed: false } : EMPTY),
    () => ({ ...EMPTY, failed: true }),
  ).finally(() => { inflight = null; });
  return inflight;
}

/** Drop the cache after the playbook is saved so the next editor re-reads it. */
export function invalidatePlaybookTags() { cached = null; }

/** Union of defaults, playbook tags and already-selected tags, preserving that order without duplicates. */
export function mergeTagOptions(defaults: readonly string[], custom: readonly string[], selected: readonly string[]) {
  return [...new Set([...defaults, ...custom, ...selected])];
}

export function usePlaybookTags(): PlaybookTags {
  const [tags, setTags] = useState<PlaybookTags>(() => cached ?? EMPTY);
  useEffect(() => {
    if (cached) return;
    let live = true;
    void load().then((next) => { if (live) setTags(next); });
    return () => { live = false; };
  }, []);
  return tags;
}

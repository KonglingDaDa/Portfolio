import { useLayoutEffect, useRef } from 'react';

/** Capture this signal before awaiting work in an identity-keyed editor. */
export function useEditorLifetime() {
  const lifetime = useRef<AbortSignal | null>(null);
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller.signal;
    return () => controller.abort();
  }, []);
  return lifetime;
}

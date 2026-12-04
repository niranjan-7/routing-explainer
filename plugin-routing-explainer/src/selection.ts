import { useEffect, useState } from 'react';

/** The task another part of Flex asked the Explainer to open (React 17: no useSyncExternalStore). */
let selected: { sid: string; nonce: number } | null = null;
const listeners = new Set<() => void>();

export function selectTask(sid: string): void {
  selected = { sid, nonce: (selected?.nonce ?? 0) + 1 };
  listeners.forEach((l) => l());
}

export function useSelectedTask(): { sid: string; nonce: number } | null {
  const [value, setValue] = useState(selected);
  useEffect(() => {
    const l = () => setValue(selected);
    listeners.add(l);
    l(); // pick up a selection made before this view mounted
    return () => {
      listeners.delete(l);
    };
  }, []);
  return value;
}

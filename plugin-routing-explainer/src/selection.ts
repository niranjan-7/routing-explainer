import { useEffect, useState } from 'react';

/**
 * What another part of Flex asked the Explainer to open: a task, or the stuck tasks if `sid` is null
 * (React 17: no useSyncExternalStore).
 */
type Selection = { sid: string | null; nonce: number };
let selected: Selection | null = null;
const listeners = new Set<() => void>();

function select(sid: string | null): void {
  selected = { sid, nonce: (selected?.nonce ?? 0) + 1 };
  listeners.forEach((l) => l());
}
export const selectTask = (sid: string): void => select(sid);
export const selectStuckTasks = (): void => select(null);

export function useSelection(): Selection | null {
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

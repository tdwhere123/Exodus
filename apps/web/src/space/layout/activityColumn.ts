import { createContext, use, useState } from "react";

/** The dock and the panel surface share DOM measurements only within their workspace. */
export function createActivityColumn() {
  let column: HTMLElement | null = null;
  let cardHost: HTMLElement | null = null;
  let reserve: string | null = null;
  const listeners = new Set<() => void>();
  function notify() {
    for (const listener of listeners) listener();
  }
  return {
    bindActivityColumn(element: HTMLElement | null) {
      if (column === element) return;
      column = element;
      notify();
    },
    bindActivityCardHost(element: HTMLElement | null) {
      if (cardHost === element) return;
      cardHost = element;
      notify();
    },
    publishActivityDockReserve(next: string | null) {
      if (reserve === next) return;
      reserve = next;
      notify();
    },
    subscribeActivityColumn(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    readActivityColumn: () => column,
    readActivityCardHost: () => cardHost,
    readActivityDockReserve: () => reserve,
  };
}

export const ActivityColumnContext = createContext<ReturnType<typeof createActivityColumn> | null>(
  null,
);

export function useActivityColumn() {
  const shared = use(ActivityColumnContext);
  // Standalone layout surfaces have no external dock.
  const [local] = useState(() => shared ?? createActivityColumn());
  return shared ?? local;
}

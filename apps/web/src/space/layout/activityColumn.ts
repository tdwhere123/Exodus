let column: HTMLElement | null = null;
let cardHost: HTMLElement | null = null;
let reserve: string | null = null;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

/** The activity column is rendered in its own React root, so the dock reads the element from here. */
export function bindActivityColumn(element: HTMLElement | null) {
  if (column === element) return;
  column = element;
  notify();
}

/** In-flow mount for the existing card when the column cannot dock beside the conversation. */
export function bindActivityCardHost(element: HTMLElement | null) {
  if (cardHost === element) return;
  cardHost = element;
  notify();
}

export function publishActivityDockReserve(next: string | null) {
  if (reserve === next) return;
  reserve = next;
  notify();
}

export function subscribeActivityColumn(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function readActivityColumn() {
  return column;
}

export function readActivityCardHost() {
  return cardHost;
}

export function readActivityDockReserve() {
  return reserve;
}

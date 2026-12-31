export interface RetainedScrollAnchor {
  readonly key: string;
  /** Position of the row's top relative to the scrolling viewport. */
  readonly offset: number;
}

export interface RetainedScrollViewport {
  readonly captureAnchor?: () => RetainedScrollAnchor | undefined;
  readonly pendingTop: () => number | undefined;
  readonly cancelPending: () => void;
  readonly restoreAfterLayout: (
    top: number,
    isAttached: () => boolean,
    anchor?: RetainedScrollAnchor,
  ) => () => void;
}

// The retained portal knows when a DOM node moves, not how its virtual list lays out.
const owners = new WeakMap<HTMLElement, RetainedScrollViewport>();

export function registerRetainedScrollViewport(
  element: HTMLElement,
  owner: RetainedScrollViewport,
) {
  owners.set(element, owner);
  return () => {
    if (owners.get(element) === owner) owners.delete(element);
  };
}

export function retainedScrollViewport(element: HTMLElement): RetainedScrollViewport | undefined {
  return owners.get(element);
}

/** An explicit scrollIntoView/focus command supersedes its owning viewport's handoff. */
export function cancelRetainedScrollForTarget(target: HTMLElement): void {
  for (let element: HTMLElement | null = target; element; element = element.parentElement) {
    const owner = owners.get(element);
    if (!owner) continue;
    owner.cancelPending();
    return;
  }
}

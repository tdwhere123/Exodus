import { flushSync } from "react-dom";

type ResizeCallback = (entries: readonly ResizeObserverEntry[]) => void;

interface Subscription {
  readonly callback: ResizeCallback;
  active: boolean;
}

interface Target {
  readonly subscriptions: Set<Subscription>;
  waiting: Set<Subscription> | null;
  last: ResizeObserverEntry | null;
}

let observer: ResizeObserver | null = null;
const targets = new Map<Element, Target>();
const pendingBatches = new Map<Subscription, Map<Element, ResizeObserverEntry>>();
let frame: number | undefined;

function flushPending() {
  frame = undefined;
  if (pendingBatches.size === 0) return;
  const batches = Array.from(pendingBatches.entries());
  pendingBatches.clear();
  flushSync(() => {
    for (const [subscription, batch] of batches) {
      if (!subscription.active) continue;
      try {
        subscription.callback([...batch.values()]);
      } catch (error) {
        queueMicrotask(() => {
          throw error;
        });
      }
    }
  });
}

function deliver(entries: readonly ResizeObserverEntry[]) {
  let queued = false;
  for (const entry of entries) {
    const target = targets.get(entry.target);
    if (!target) continue;
    let recipients = target.subscriptions;
    if (target.waiting) {
      // Re-observing for a new subscriber redelivers an unchanged size to everyone else too.
      const previous = target.last?.contentRect;
      if (
        previous?.width === entry.contentRect.width &&
        previous.height === entry.contentRect.height
      ) {
        recipients = target.waiting;
      }
      target.waiting = null;
    }
    target.last = entry;
    for (const subscription of recipients) {
      if (!subscription.active) continue;
      const batch = pendingBatches.get(subscription);
      if (batch) batch.set(entry.target, entry);
      else pendingBatches.set(subscription, new Map([[entry.target, entry]]));
      queued = true;
    }
  }
  if (!queued || frame !== undefined) return;
  // Microtasks still run during the native ResizeObserver delivery. A callback
  // that changes the layout can requeue a node the browser already visited.
  // Commit the latest measurements together before the next frame instead.
  frame = requestAnimationFrame(flushPending);
}

/** Coalesces size changes and applies them before the next frame, outside observer delivery. */
export function observeResize(
  elements: Element | readonly Element[],
  callback: ResizeCallback,
): () => void {
  if (typeof ResizeObserver === "undefined") return () => {};
  const shared = (observer ??= new ResizeObserver(deliver));
  const subscription: Subscription = { callback, active: true };
  const observed: readonly Element[] = Array.isArray(elements) ? elements : [elements as Element];
  for (const element of observed) {
    const target = targets.get(element);
    if (!target) {
      targets.set(element, { subscriptions: new Set([subscription]), waiting: null, last: null });
      shared.observe(element);
      continue;
    }
    target.subscriptions.add(subscription);
    if (!target.last) continue;
    (target.waiting ??= new Set()).add(subscription);
    shared.unobserve(element);
    shared.observe(element);
  }
  return () => {
    if (!subscription.active) return;
    subscription.active = false;
    pendingBatches.delete(subscription);
    const unobserved = observed.filter((element) => {
      const target = targets.get(element);
      if (!target?.subscriptions.delete(subscription)) return false;
      target.waiting?.delete(subscription);
      return target.subscriptions.size === 0 && targets.delete(element);
    });
    if (targets.size > 0) {
      for (const element of unobserved) shared.unobserve(element);
    } else {
      pendingBatches.clear();
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
      observer?.disconnect();
      observer = null;
    }
  };
}

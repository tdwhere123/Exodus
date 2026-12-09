import * as Option from "effect/Option";
import { type AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";

/**
 * `Atom.makeRefreshOnSignal` subscribes to the signal, so a query that outlives its view on an
 * idle TTL still re-runs on every change. Reading the signal as a dependency instead lets the
 * registry re-run a mounted query right away and only mark an idle one stale, which then
 * refreshes on its next read.
 */
export const refreshOnSignalWhileRead =
  <V>(signal: Atom.Atom<unknown>, isFinal: (value: V) => boolean) =>
  <A extends V>(self: Atom.Atom<A>): Atom.Atom<A> => {
    // The signal value each registry's data was read under. Held outside the node because the
    // registry can sweep this node while `self` keeps the data, and the rebuilt node must still
    // see a change it missed.
    const readUnder = new WeakMap<AtomRegistry.AtomRegistry, unknown>();
    return Atom.transform(
      self,
      (get) => {
        const current = get(signal);
        get.subscribe(self, (value) => get.setSelf(value));
        const changed =
          readUnder.has(get.registry) && !Object.is(readUnder.get(get.registry), current);
        readUnder.set(get.registry, current);
        if (changed && !isFinal(get.once(self))) get.refresh(self);
        return get.once(self);
      },
      { initialValueTarget: self },
    );
  };

export const refreshEveryUntilFinal =
  <V>(intervalMs: number, isFinal: (value: V) => boolean) =>
  <A extends V>(self: Atom.Atom<A>): Atom.Atom<A> =>
    Atom.transform(
      self,
      (get) => {
        const value = get(self);
        if (!isFinal(value)) {
          // @effect-diagnostics-next-line globalTimers:off - Mirrors `Atom.withRefresh`, outside an Effect runtime.
          const handle = setTimeout(() => get.refresh(self), intervalMs);
          get.addFinalizer(() => clearTimeout(handle));
        }
        return value;
      },
      { initialValueTarget: self },
    );

const isStale = (result: AsyncResult.AsyncResult<unknown, unknown>, staleTimeMs: number) => {
  if (result.waiting) return false;
  const success =
    result._tag === "Failure" ? Option.getOrUndefined(result.previousSuccess) : result;
  if (success?._tag !== "Success") return result._tag === "Failure";
  // @effect-diagnostics-next-line globalDate:off - `AsyncResult` timestamps come from `Date.now`.
  return Date.now() - success.timestamp >= staleTimeMs;
};

/**
 * Stale-while-revalidate on every mount. `Atom.swr` checks only when its node builds, which an idle
 * TTL skips on a remount; this layer has no TTL (a transform drops it) while `self` keeps the cache.
 * It reads `self` as a dependency, not a subscription, so `self` goes idle with its last reader.
 */
export const revalidateOnMount =
  (staleTimeMs: number) =>
  <A, E>(
    self: Atom.Atom<AsyncResult.AsyncResult<A, E>>,
  ): Atom.Atom<AsyncResult.AsyncResult<A, E>> =>
    Atom.transform(
      self,
      (get) => {
        const current = get(self);
        if (Option.isNone(get.self()) && isStale(current, staleTimeMs)) {
          let active = true;
          get.addFinalizer(() => {
            active = false;
          });
          // Deferred out of the build, which runs while React renders. A plain read drops this
          // node before the task runs, so only a mount refetches.
          get.registry.schedulerAsync.makeDispatcher().scheduleTask(() => {
            if (active && isStale(get.once(self), staleTimeMs)) get.refresh(self);
          }, 0);
        }
        return current;
      },
      { initialValueTarget: self },
    );

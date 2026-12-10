import type { EnvironmentThreadState } from "@exodus/client-runtime/execution";
import { arrayElementsEqual, parseThreadKey } from "@exodus/client-runtime/protocol/identity";
import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import { BindingId, type EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";

import { environmentThreadDetails } from "~/environments/threads";

import { timelineItemKey } from "../timelineState";

export type TimelineLiveItems = ReadonlyMap<string, TimelineWindowItem["item"]>;

type LiveItemsBindingsInput =
  | readonly [string, string][]
  | {
      readonly activeBindingId: string | null;
      readonly bindings: readonly [string, string][];
    };

interface LiveItemsAtomMeta {
  readonly bindingIds: ReadonlyArray<string>;
  readonly slices: ReadonlyArray<unknown>;
  readonly drainingBindingIds: ReadonlySet<string>;
  readonly settledCarryover: ReadonlyMap<string, TimelineWindowItem["item"]>;
}

const liveItemsMetaByMap = new WeakMap<TimelineLiveItems, LiveItemsAtomMeta>();

function isHistoricalSegmentSettled(state: EnvironmentThreadState): boolean {
  if (state.status === "deleted" || state.status === "absent" || Option.isSome(state.error)) {
    return true;
  }
  if (state.status !== "live") return false;
  return !Option.exists(
    state.data,
    (projection) =>
      projection.runs.some(
        (run) =>
          run.status === "preparing" ||
          run.status === "queued" ||
          run.status === "starting" ||
          run.status === "running",
      ) ||
      projection.turnItems.some(
        (item) =>
          item.status === "pending" ||
          item.status === "running" ||
          (item.type === "assistant_message" && item.streaming),
      ),
  );
}

function sameStringSet(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) return false;
  for (const entry of left) {
    if (!right.has(entry)) return false;
  }
  return true;
}

export const liveItemsAtom = Atom.family((bindingsKey: string) => {
  const parsed = JSON.parse(bindingsKey) as LiveItemsBindingsInput;
  const rawPairs = Array.isArray(parsed)
    ? parsed
    : (parsed as { readonly bindings: readonly [string, string][] }).bindings;
  const scopedActiveBindingId = Array.isArray(parsed)
    ? undefined
    : (parsed as { readonly activeBindingId: string | null }).activeBindingId;
  const bindings = rawPairs.map(([bindingId, key]) => {
    const ref = parseThreadKey(key);
    return {
      bindingId: BindingId.make(bindingId),
      ref,
      environmentId: ref.environmentId,
      threadId: ref.threadId,
      atom: environmentThreadDetails.timelineVisibleTurnItemsAtom(ref),
    };
  });
  const distinctEnvironmentIds: readonly EnvironmentId[] = [
    ...new Set(bindings.map((entry) => entry.environmentId)),
  ];

  return Atom.make((get): TimelineLiveItems => {
    const previousItems = Option.getOrNull(get.self<TimelineLiveItems>());
    const previousMeta = previousItems ? liveItemsMetaByMap.get(previousItems) : undefined;
    const filterInactiveHistory =
      scopedActiveBindingId !== undefined &&
      typeof environmentThreadDetails.activeThreadIdsAtom === "function";

    const nextDraining = new Set<string>();
    const nextCarryover = new Map(previousMeta?.settledCarryover);
    let carryoverChanged = false;

    if (filterInactiveHistory) {
      const runningThreadIds = new Set<string>();
      for (const envId of distinctEnvironmentIds) {
        for (const id of get(environmentThreadDetails.activeThreadIdsAtom(envId))) {
          runningThreadIds.add(id);
        }
      }
      for (const entry of bindings) {
        if (entry.bindingId === scopedActiveBindingId) continue;
        if (runningThreadIds.has(entry.threadId)) {
          nextDraining.add(entry.bindingId);
        } else if (previousMeta?.drainingBindingIds.has(entry.bindingId)) {
          const detailStateAtom =
            typeof environmentThreadDetails.stateAtom === "function"
              ? environmentThreadDetails.stateAtom(entry.ref)
              : null;
          const detailState = detailStateAtom !== null ? get.once(detailStateAtom) : null;
          if (
            detailStateAtom !== null &&
            detailState !== null &&
            !isHistoricalSegmentSettled(detailState)
          ) {
            nextDraining.add(entry.bindingId);
            get.subscribe(detailStateAtom, (nextState) => {
              if (isHistoricalSegmentSettled(nextState)) get.refreshSelf();
            });
          } else {
            for (const { item } of get.once(entry.atom)) {
              nextCarryover.set(
                timelineItemKey({ bindingId: entry.bindingId, turnItemId: item.id }),
                item,
              );
            }
            carryoverChanged = true;
          }
        }
      }
    }

    const activeEntries = filterInactiveHistory
      ? bindings.filter(
          (entry) => entry.bindingId === scopedActiveBindingId || nextDraining.has(entry.bindingId),
        )
      : bindings;

    const currentBindingIds = activeEntries.map((entry) => entry.bindingId);
    const currentSlices = activeEntries.map((entry) => get(entry.atom));
    if (
      !carryoverChanged &&
      previousItems !== null &&
      previousMeta !== undefined &&
      sameStringSet(previousMeta.drainingBindingIds, nextDraining) &&
      arrayElementsEqual(previousMeta.bindingIds, currentBindingIds) &&
      arrayElementsEqual(previousMeta.slices, currentSlices)
    ) {
      return previousItems;
    }

    const items = new Map<string, TimelineWindowItem["item"]>(nextCarryover);
    for (let index = 0; index < activeEntries.length; index += 1) {
      const { bindingId } = activeEntries[index]!;
      const rows = currentSlices[index] as ReturnType<
        typeof environmentThreadDetails.timelineVisibleTurnItemsAtom
      > extends Atom.Atom<infer R>
        ? R
        : never;
      for (const { item } of rows) {
        items.set(timelineItemKey({ bindingId, turnItemId: item.id }), item);
      }
    }
    liveItemsMetaByMap.set(items, {
      bindingIds: currentBindingIds,
      slices: currentSlices,
      drainingBindingIds: nextDraining,
      settledCarryover: nextCarryover,
    });
    return items;
  }).pipe(Atom.setIdleTTL(0));
});

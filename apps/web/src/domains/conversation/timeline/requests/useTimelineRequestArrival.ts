import { useLayoutEffect, useRef } from "react";
import { isThreadApprovalKind, threadRequestAction } from "@exodus/client-runtime/execution";
import type { ExecutionRuntimeRequest } from "@exodus/contracts/execution";
import type { RuntimeRequestId } from "@exodus/contracts/protocol/identity";
import { ATTENTION_ARRIVAL_DURATION_MS, EXODUS_EASE_SMOOTH } from "~/ui/motion/motionTokens";

export interface TimelineRequestArrivalSnapshot {
  readonly scope: string;
  readonly ids: ReadonlyMap<RuntimeRequestId, boolean>;
}

/** Keep previously observed but non-actionable IDs in the baseline. */
export function timelineRequestArrivalSnapshot(
  scope: string,
  requests: readonly ExecutionRuntimeRequest[],
): TimelineRequestArrivalSnapshot {
  return {
    scope,
    ids: new Map(
      requests
        .filter((request) => request.kind === "user_input" || isThreadApprovalKind(request.kind))
        .map((request) => [request.id, threadRequestAction(request) !== null]),
    ),
  };
}

/** A mounted live viewport consumes arrivals, not card mount events or historical rows. */
export function useTimelineRequestArrival({
  snapshot,
  enabled,
  viewport,
}: {
  readonly snapshot: TimelineRequestArrivalSnapshot | null | undefined;
  readonly enabled: boolean;
  readonly viewport: () => HTMLElement | null | undefined;
}) {
  const seen = useRef<{ scope: string; ids: Set<RuntimeRequestId> } | null>(null);
  const candidates = useRef<Set<RuntimeRequestId>>(new Set());
  const playing = useRef<Animation | null>(null);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- compares live snapshots and decorates one exact mounted actionable card; no render state or layout writes
  useLayoutEffect(() => {
    if (!snapshot || !enabled || document.visibilityState !== "visible") {
      seen.current = null;
      candidates.current.clear();
      playing.current?.cancel();
      return;
    }

    const { scope, ids: statuses } = snapshot;
    const previous = seen.current;
    if (previous?.scope !== scope) {
      seen.current = { scope, ids: new Set(statuses.keys()) };
      candidates.current.clear();
      playing.current?.cancel();
      return;
    }
    for (const [id, actionable] of statuses) {
      if (!previous.ids.has(id) && actionable) candidates.current.add(id);
      previous.ids.add(id);
    }
    for (const id of candidates.current) {
      if (statuses.get(id) !== true) candidates.current.delete(id);
    }
    if (!candidates.current.size) return;
    const root = viewport();
    if (!root) {
      candidates.current.clear();
      return;
    }
    const reveal = () => {
      if (
        document.visibilityState !== "visible" ||
        window.matchMedia("(forced-colors: active)").matches
      ) {
        candidates.current.clear();
        return;
      }
      const bounds = root.getBoundingClientRect();
      for (const card of root.querySelectorAll<HTMLElement>("[data-timeline-runtime-request-id]")) {
        const id = card.dataset.timelineRuntimeRequestId as RuntimeRequestId | undefined;
        if (!id || !candidates.current.has(id)) continue;
        // A mounted card that is not actionable or visible is consumed, never replayed.
        candidates.current.delete(id);
        const surface = card.querySelector<HTMLElement>('[data-slot="timeline-request-surface"]');
        if (card.dataset.requestActionable !== "true" || !surface) continue;
        const rect = surface.getBoundingClientRect();
        if (rect.height <= 0 || rect.bottom <= bounds.top || rect.top >= bounds.bottom) continue;
        if (typeof surface.animate !== "function") continue;
        playing.current?.cancel();
        const paper = getComputedStyle(surface).backgroundColor;
        playing.current = surface.animate(
          [
            { backgroundColor: "color-mix(in srgb, var(--ex-accent) 12%, " + paper + ")" },
            { backgroundColor: paper },
          ],
          {
            duration: ATTENTION_ARRIVAL_DURATION_MS,
            easing: "cubic-bezier(" + EXODUS_EASE_SMOOTH.join(",") + ")",
          },
        );
        playing.current.id = "exodus-attention-arrival";
        candidates.current.clear();
        break;
      }
    };
    reveal();
    if (!candidates.current.size) return;
    // The virtual list can mount the matching row after the live request snapshot.
    // Observe only this brief outstanding arrival; unrelated streaming text never
    // creates a candidate and therefore never runs an observer.
    const observer = new MutationObserver(() => {
      reveal();
      if (!candidates.current.size) observer.disconnect();
    });
    observer.observe(root, { childList: true, subtree: true });
    const stopWhenHidden = () => {
      if (document.visibilityState !== "visible") observer.disconnect();
    };
    document.addEventListener("visibilitychange", stopWhenHidden);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", stopWhenHidden);
    };
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- owns the document visibility listener and cancels the DOM animation when hidden or unmounted
  useLayoutEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") {
        candidates.current.clear();
        playing.current?.cancel();
        seen.current = null;
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      playing.current?.cancel();
    };
  }, []);
}

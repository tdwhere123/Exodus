import type { ExecutionRun } from "@exodus/contracts/execution";
import { useEffectEvent, useLayoutEffect, useRef, type RefObject } from "react";
import type { ComposerSendState } from "@exodus/client-runtime/conversation/composer";
import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import {
  EXODUS_EASE_SPATIAL,
  PORTRAIT_TURN_REACTION,
  useExodusReducedMotion,
} from "~/ui/motion/motionTokens";

type ReactionRun = Pick<ExecutionRun, "id" | "status" | "startedAt" | "completedAt">;
export interface MainPortraitReactionSource {
  readonly sendScope: string;
  /** A different binding, Host or conversation is a fresh baseline, not an event. */
  readonly bindingKey: string;
  readonly runs: readonly ReactionRun[];
  /** null represents an unavailable/unactionable attention projection. */
  readonly attentionIds: readonly string[] | null;
}
type NeighborTurnReaction = keyof typeof PORTRAIT_TURN_REACTION;

const live = new Set<ExecutionRun["status"]>([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);

/** Look only at changes in the same authoritative binding, never historical outcomes. */
export function projectedNeighborReaction(
  previous: MainPortraitReactionSource | null,
  current: MainPortraitReactionSource | null,
): NeighborTurnReaction | null {
  if (!previous || !current || previous.bindingKey !== current.bindingKey) return null;
  if (
    previous.attentionIds !== null &&
    current.attentionIds?.some((id) => !previous.attentionIds!.includes(id))
  ) {
    return "curious";
  }
  if (previous.runs === current.runs) return null;
  const liveIds = new Set(previous.runs.filter((run) => live.has(run.status)).map((run) => run.id));
  return current.runs.some(
    (run) =>
      liveIds.has(run.id) &&
      run.status === "completed" &&
      run.startedAt !== null &&
      run.completedAt !== null,
  )
    ? "done"
    : null;
}

function newlyAcceptedSend(
  previous: ComposerSendState | undefined,
  current: ComposerSendState | undefined,
) {
  return (
    (previous?.phase === "sending" || previous?.phase === "unknown") &&
    (current?.phase === "accepted_running" || current?.phase === "accepted_queued") &&
    previous.requestId === current.requestId
  );
}

function visiblePortrait(root: HTMLElement | null): HTMLElement | null {
  if (
    !root ||
    document.visibilityState !== "visible" ||
    root.closest('[inert], [aria-hidden="true"], [data-timeline-viewing-history="true"]')
  )
    return null;
  const target = root.querySelector<HTMLElement>(
    '[data-slot="neighbor-avatar"][data-variant="headshot"] [data-slot="portrait-stage"]:not([data-fallback])',
  );
  if (!target) return null;
  const style = getComputedStyle(target);
  if (
    style.visibility === "hidden" ||
    style.display === "none" ||
    style.opacity === "0" ||
    (target.checkVisibility &&
      !target.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
  )
    return null;
  const rect = target.getBoundingClientRect();
  if (
    !rect.width ||
    !rect.height ||
    rect.bottom <= 0 ||
    rect.top >= innerHeight ||
    rect.right <= 0 ||
    rect.left >= innerWidth
  )
    return null;
  // First send already has a spatial portrait handoff; do not pile an ack on it.
  if (
    target
      .closest('[data-slot="neighbor-avatar-stage"]')
      ?.getAnimations()
      .some((animation) => animation.playState === "running")
  )
    return null;
  return target;
}

/** A visual-only owner: no timers, remounts, animation queue or React frame updates.
 * Each current event replaces the previous motion; hiding or changing scope cancels it. */
export function useMainPortraitReactions(
  rootRef: RefObject<HTMLElement | null>,
  source: MainPortraitReactionSource | null | undefined,
) {
  const reduced = useExodusReducedMotion();
  const previous = useRef<MainPortraitReactionSource | null>(null);
  const active = useRef<{ animation: Animation; observer: IntersectionObserver } | null>(null);
  const cancel = useEffectEvent(() => {
    const prior = active.current;
    active.current = null;
    prior?.observer.disconnect();
    prior?.animation.cancel();
  });
  const play = useEffectEvent((reaction: NeighborTurnReaction) => {
    cancel();
    if (reduced) return;
    const target = visiblePortrait(rootRef.current);
    if (!target) return;
    const { peak, duration } = PORTRAIT_TURN_REACTION[reaction];
    const animation = target.animate(
      [{ transform: "none" }, { transform: peak, offset: 0.44 }, { transform: "none" }],
      { duration, easing: `cubic-bezier(${EXODUS_EASE_SPATIAL.join(",")})` },
    );
    animation.id = "exodus-neighbor-" + reaction;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry && !entry.isIntersecting && active.current?.animation === animation) cancel();
    });
    observer.observe(target);
    active.current = { animation, observer };
    const settle = () => {
      observer.disconnect();
      if (active.current?.animation === animation) active.current = null;
    };
    void animation.finished.then(settle, settle);
  });

  const scope = source?.sendScope ?? null;
  const bindingKey = source?.bindingKey ?? null;
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- external receipt listener owns only the decorative animation resource
  useLayoutEffect(() => {
    if (!scope || !bindingKey || reduced) return;
    const store = defaultInteractionTargetStore;
    let prior = store.getComposerSendState(scope);
    const unsubscribe = store.subscribeSendState(scope, () => {
      const current = store.getComposerSendState(scope);
      const accepted =
        newlyAcceptedSend(prior, current) &&
        current !== undefined &&
        "requestId" in current &&
        store.getAcceptedHandoffs(scope).some((handoff) => handoff.requestId === current.requestId);
      prior = current;
      if (accepted) play("ack");
    });
    const visibilityChanged = () => {
      if (document.visibilityState !== "visible") {
        cancel();
        previous.current = null;
      }
    };
    document.addEventListener("visibilitychange", visibilityChanged);
    return () => {
      unsubscribe();
      document.removeEventListener("visibilitychange", visibilityChanged);
      cancel();
      previous.current = null;
    };
  }, [scope, bindingKey, reduced]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- compare live run/request identities, never synchronize domain state
  useLayoutEffect(() => {
    const current = source ?? null;
    const reaction = projectedNeighborReaction(previous.current, current);
    previous.current = current;
    if (reaction && !reduced) play(reaction);
  }, [source, reduced]);
}

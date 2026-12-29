import { selectDisclosureGrants } from "@exodus/client-runtime/access";
import {
  selectCorrelationsForEvent,
  selectObservationCursorHealth,
  selectObservationRules,
  selectRecentObservationEvents,
  type ObservationProjectionState,
} from "@exodus/client-runtime/observation";
import {
  hasCollectionAttempts,
  type ObservationEvent,
  type ObservationSubscription,
} from "@exodus/contracts/observation";
import type {
  ConversationId,
  ObservationEventId,
  ObservationSubscriptionId,
} from "@exodus/contracts/protocol/identity";

import type { InteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import type { ExodusProjectionStatus } from "~/environments/exodus";

export type ObservationFailureTag = "auth_failed" | "rate_limited";

export function readObservationFailure(payload: unknown): {
  readonly tag: ObservationFailureTag;
  readonly reason: string | null;
} | null {
  if (typeof payload !== "object" || payload === null || !("_tag" in payload)) return null;
  const tag = payload._tag;
  if (tag !== "auth_failed" && tag !== "rate_limited") return null;
  const reason =
    "reason" in payload && typeof payload.reason === "string" && payload.reason.trim().length > 0
      ? payload.reason.trim()
      : null;
  return { tag, reason };
}

export interface ObservationClue {
  readonly correlationId: string;
  readonly eventId: ObservationEventId;
  readonly targetKind: string;
  readonly targetId: string;
  readonly summaryTitle: string;
}

export interface ProjectedObservationResource {
  readonly subscription: ObservationSubscription | null;
  readonly linked: { readonly activeRules: number; readonly unrevokedDisclosures: number } | null;
  readonly collection: NonNullable<ObservationSubscription["collection"]> | null;
  readonly coverageMode: string;
  readonly hasHistoryGap: boolean;
  readonly gapReason: string | null;
  readonly coveredFromAt: string | null;
  readonly coveredThroughAt: string | null;
  readonly lastSyncAt: string | null;
  readonly intervals: ReadonlyArray<{
    readonly key: string;
    readonly mode: string;
    readonly fromAt: string | null;
    readonly throughAt: string | null;
    readonly gapReason: string | null;
  }>;
  readonly clues: ReadonlyArray<ObservationClue>;
  readonly failure: ReturnType<typeof readObservationFailure>;
  readonly focusedTitle: string | null;
}

export function canShowObservationEvents(
  status: ExodusProjectionStatus<ObservationProjectionState>["status"],
  subscription: ObservationSubscription | null | undefined,
) {
  return (
    status === "ready" &&
    (subscription?.status === "active" || subscription?.status === "paused")
  );
}

export function projectObservationResource(
  { state, status }: ExodusProjectionStatus<ObservationProjectionState>,
  subscriptionId: ObservationSubscriptionId,
  eventId?: ObservationEventId,
): ProjectedObservationResource {
  const subscription = state.subscriptions[subscriptionId] ?? null;
  const health = selectObservationCursorHealth(state, subscriptionId);
  const readable = canShowObservationEvents(status, subscription);
  const events = readable ? selectRecentObservationEvents(state, { subscriptionId }) : [];
  const clues = events.flatMap((event) =>
    selectCorrelationsForEvent(state, event.eventId).map((correlation) => ({
      correlationId: correlation.correlationId,
      eventId: event.eventId,
      targetKind: correlation.targetKind,
      targetId: correlation.targetId,
      summaryTitle: event.summaryTitle,
    })),
  );
  let failure: ReturnType<typeof readObservationFailure> = null;
  if (subscription && !hasCollectionAttempts(subscription)) {
    for (const event of events) {
      const next = readObservationFailure(event.payload);
      if (next) failure = next;
    }
  }
  const focused = eventId ? state.events[eventId] : undefined;
  return {
    subscription,
    linked:
      subscription && status === "ready"
        ? {
            activeRules: selectObservationRules(state, { subscriptionId, status: "active" }).length,
            unrevokedDisclosures: selectDisclosureGrants(state, { subscriptionId }).length,
          }
        : null,
    collection: health.collection ?? null,
    coverageMode: health.coverageMode,
    hasHistoryGap: health.hasHistoryGap,
    gapReason: health.gapReason,
    coveredFromAt: health.coveredFromAt,
    coveredThroughAt: health.coveredThroughAt,
    lastSyncAt: health.lastSyncAt,
    intervals: health.coverageIntervals.map((interval) => ({
      key: `${interval.subscriptionId}:${interval.cursorVersion}:${interval.intervalOrdinal}`,
      mode: interval.coverageMode,
      fromAt: interval.coveredFromAt,
      throughAt: interval.coveredThroughAt,
      gapReason: interval.gapReason,
    })),
    clues,
    failure,
    focusedTitle:
      readable && focused?.subscriptionId === subscriptionId ? focused.summaryTitle : null,
  };
}

export interface ObservationDraftInsertResult {
  readonly inserted: boolean;
  readonly conversationId: ConversationId | null;
}

/**
 * Adds an observation fact to the current conversation draft.
 * The active conversation is read and never replaced.
 */
export function bringObservationIntoConversation(
  store: Pick<InteractionTargetStore, "getActiveTarget" | "getDraft" | "setDraftText"> &
    Partial<Pick<InteractionTargetStore, "setDraftSelection">>,
  input: {
    readonly subscriptionId: ObservationSubscriptionId;
    readonly eventId?: ObservationEventId | undefined;
    readonly label: string;
    readonly excerpt: string;
  },
): ObservationDraftInsertResult {
  const target = store.getActiveTarget();
  if (!target) return { inserted: false, conversationId: null };
  const label = input.label.trim() || "Observation";
  const excerpt = input.excerpt.trim() || label;
  if (typeof store.setDraftSelection === "function") {
    store.setDraftSelection(target.conversationId, {
      resource: {
        kind: "observation",
        subscriptionId: input.subscriptionId,
        ...(input.eventId === undefined ? {} : { eventId: input.eventId }),
      },
      label,
      excerpt,
    });
    return { inserted: true, conversationId: target.conversationId };
  }
  const existing = store.getDraft(target.conversationId)?.text ?? "";
  const citation = input.eventId
    ? `Observation ${label} (${input.eventId})`
    : `Observation ${label} (${input.subscriptionId})`;
  const next =
    existing.trim().length === 0
      ? citation
      : /\s$/.test(existing)
        ? `${existing}${citation}`
        : `${existing}\n${citation}`;
  store.setDraftText(target.conversationId, next);
  return { inserted: true, conversationId: target.conversationId };
}

export function historyFailureForEvent(event: Pick<ObservationEvent, "payload">) {
  return readObservationFailure(event.payload);
}

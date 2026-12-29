import { calendarSourceDefinition } from "@exodus/connector-calendar/definition";
import { issueSourceDefinition } from "@exodus/connector-issue/definition";
import { gmailConfigFromRecord, mailSourceDefinition } from "@exodus/connector-mail/definition";
import { newsSourceDefinition } from "@exodus/connector-news/definition";
import { pullRequestSourceDefinition } from "@exodus/connector-pull-request/definition";
import { imapConfigFromRecord, type ObservationSubscription } from "@exodus/contracts/observation";
import type { ObservationFactBatch } from "@exodus/observation-core/collector";
import type { ObservationCommitReceipt } from "@exodus/observation-core/sink";
import type { ObservationCursor } from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";

import { readVisibleObservationBaseline } from "../../observation/feed/ObservationFeedLive.ts";
import { isNotifiableNewsChange } from "../../observation/subscription/newsSource.ts";
import { canonicalObservationSourceKind } from "../../observation/subscription/sourceKindSupport.ts";
import { recordNotificationViewInTx } from "../../observation/truth/observationStore.ts";

type Connector =
  | "gmail"
  | "imap"
  | "calendar"
  | "calendar-reminders-only"
  | "news"
  | "memory"
  | "issue"
  | "pull-request";

// Called only by the built-in connector poller, after rechecking the live subscription
// and its account generation, but BEFORE the sink can write a new baseline witness.
export const notificationSourceInTx = Effect.fn("ConnectorNotifications.source")(function* (
  live: ObservationSubscription,
  cursor: ObservationCursor | null,
  batch: ObservationFactBatch,
  calendarDelta: boolean,
) {
  if (
    (cursor?.cursorToken == null && batch.sourceKind !== calendarSourceDefinition.kind) ||
    !batch.facts.length ||
    live.status !== "active" ||
    live.exclusiveBotId !== null ||
    live.subscriptionId !== batch.subscriptionId ||
    (cursor !== null && live.subscriptionId !== cursor.subscriptionId) ||
    canonicalObservationSourceKind(live.sourceKind) !== batch.sourceKind
  )
    return null;
  const personal =
    live.ownerKind === "user_private" && live.ownerId === "user" && live.projectId === null;
  const shared =
    (live.ownerKind === "project" && live.projectId === live.ownerId) || live.ownerKind === "room";
  if (!personal && !shared) return null;
  switch (batch.sourceKind) {
    case mailSourceDefinition.kind:
      if (!personal || batch.baselineSnapshot || batch.historyGap) return null;
      if (gmailConfigFromRecord(live))
        return batch.offlineBatch === undefined ? ("gmail" as const) : null;
      if (imapConfigFromRecord(live)) return "imap" as const;
      return null;
    case calendarSourceDefinition.kind:
      // A first ICS snapshot can take several commits. Google and CalDAV can also
      // rebuild under a fresh token even if a previous baseline witness exists.
      if (batch.historyGap) return null;
      if (
        cursor?.cursorToken != null &&
        calendarDelta &&
        (yield* readVisibleObservationBaseline(live.subscriptionId))
      )
        return "calendar" as const;
      // A completed snapshot may also contain a live reminder. It must not
      // promote any of the event changes captured alongside it to notices.
      return batch.baselineSnapshot && batch.coverageInterval.coveredThroughAt !== null
        ? ("calendar-reminders-only" as const)
        : null;
    case newsSourceDefinition.kind:
      return "news" as const;
    case issueSourceDefinition.kind:
      return "issue" as const;
    case pullRequestSourceDefinition.kind:
      return "pull-request" as const;
    default:
      return null;
  }
});

function meaningful(
  source: Connector,
  fact: ObservationFactBatch["facts"][number],
  since: string,
  committedAt: string,
) {
  const { payload, occurredAt } = fact;
  if (!payload || typeof payload !== "object") return false;
  switch (source) {
    case "memory":
      return (
        "kind" in payload && (payload.kind === "memory_low" || payload.kind === "memory_recovered")
      );
    case "gmail":
      return "messageAdded" in payload && payload.messageAdded === true;
    case "imap":
      // The IMAP driver emits only arrivals; UID epoch changes have no facts.
      return "status" in payload && payload.status === "present";
    case "news":
      // Dated older items may enter the bounded feed as other entries roll out.
      // For undated feeds occurredAt is the first observed time.
      return (
        isNotifiableNewsChange(payload) && fact.offlineBatch === undefined && occurredAt >= since
      );
    case "issue": {
      const transition = "transition" in payload ? payload.transition : null;
      if (!transition || typeof transition !== "object" || !("kind" in transition)) return false;
      // A later page of the initial list is not a newly opened issue.
      if (transition.kind === "issue_opened") return occurredAt >= since;
      return transition.kind !== "issue_metadata_updated";
    }
    case "pull-request":
      return "eventType" in payload && typeof payload.eventType === "string";
    case "calendar":
    case "calendar-reminders-only":
      if (!("factKind" in payload)) return false;
      // The collector checks the configured lead time. Deferred debt can also
      // include appointments which already started before commit, never alert late.
      if (payload.factKind === "upcoming_reminder")
        return Date.parse(occurredAt) > Date.parse(committedAt);
      return (
        source === "calendar" &&
        (payload.factKind === "event_created" ||
          payload.factKind === "event_updated" ||
          payload.factKind === "event_cancelled")
      );
  }
}

/** One source-bound owner notice per newly committed change. Never copy an external
 * payload, dispatch a rule, mint a grant or maintain a separate delivery cursor. */
export const recordConnectorNoticesInTx = Effect.fn("ConnectorNotifications.record")(function* (
  source: Connector | null,
  subscription: ObservationSubscription,
  batch: ObservationFactBatch,
  receipt: ObservationCommitReceipt,
) {
  if (
    !source ||
    !receipt.recordedCount ||
    receipt.subscriptionId !== subscription.subscriptionId ||
    receipt.sourceKind !== batch.sourceKind
  )
    return;
  const changes = new Map(batch.facts.map((fact) => [fact.dedupeKey, fact]));
  for (const fact of receipt.recordedFacts) {
    if (fact.status !== "recorded") continue;
    const change = changes.get(fact.dedupeKey);
    if (!change || !meaningful(source, change, subscription.createdAt, receipt.committedAt))
      continue;
    yield* recordNotificationViewInTx({
      subscriptionId: receipt.subscriptionId,
      eventId: fact.eventId,
      sourceRef: fact.sourceRef,
      createdAt: receipt.committedAt,
    });
  }
});

import { EntityVersion, NonNegativeInt, Revision } from "@exodus/contracts/protocol/identity";
import { ObservationInstant } from "@exodus/contracts/observation";
import {
  defineObservationCollectorDriver,
  makeSubscriptionConfigDecoder,
  type NormalizedObservationFactInput,
  type ObservationCollectorError,
  type ScopedObservationSubscription,
} from "@exodus/observation-core/collector";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import {
  MAIL_SOURCE_KIND,
  mailSourceDefinition,
  normalizeMailFilter,
  normalizeMailTarget,
  type MailSubscriptionConfig,
} from "./definition.ts";
import { decodeGmailProgress, encodeGmailProgress } from "./gmailProgress.ts";
import {
  makeGmailSync,
  type GmailExchange,
  type GmailFailure,
  type GmailMessage,
} from "./gmailSync.ts";

const sourceKind = MAIL_SOURCE_KIND;
const decode = makeSubscriptionConfigDecoder(mailSourceDefinition);
const transient = { _tag: "transient_unavailable", sourceKind } as const;
const unauthorized = {
  _tag: "auth_failed",
  sourceKind,
  reason: "mail_private_scope_required",
} as const;

const providerError = (failure: GmailFailure): ObservationCollectorError => {
  if (failure._tag === "auth_failed") return { _tag: "auth_failed", sourceKind };
  if (failure._tag === "rate_limited") {
    return {
      _tag: "rate_limited",
      sourceKind,
      ...(failure.retryAfterMs === undefined
        ? {}
        : { retryAfterMs: NonNegativeInt.make(failure.retryAfterMs) }),
    };
  }
  return transient;
};

export const gmailEntityKey = (id: string): string => "gmail:" + id;

// Matching and arrival classification need all labels. Only the persisted preview is capped.
const presentState = (message: GmailMessage) => ({
  status: "present" as const,
  message: { ...message, labels: message.labels.slice(0, 100) },
});

/** Read only matching IDs from this subscription's formal entity projection. */
export type ReadGmailMembership<R = never> = (
  subscriptionId: ScopedObservationSubscription["subscriptionId"],
  entityKeys: readonly string[],
) => Effect.Effect<ReadonlySet<string>, ObservationCollectorError, R>;

export function makeGmailObservationCollector<R>(
  exchange: GmailExchange,
  knownMembers: ReadGmailMembership<R>,
) {
  const sync = makeGmailSync(exchange);
  return defineObservationCollectorDriver<MailSubscriptionConfig, R>({
    definition: mailSourceDefinition,
    collect: Effect.fn("GmailObservation.collect")(function* (scope, cursor, budget) {
      const config = yield* decode(scope);
      // A connector registry entry must never make a room or Bot an email owner.
      if (
        scope.hostScope.owner.kind !== "user_private" ||
        scope.audience.kind !== "user_private" ||
        scope.hostScope.projectId !== null ||
        scope.hostScope.exclusiveBotId !== null ||
        scope.normalizedTarget !== normalizeMailTarget(config) ||
        scope.normalizedFilter !== normalizeMailFilter(config)
      )
        return yield* Effect.fail(unauthorized);

      if (cursor !== null && cursor.subscriptionId !== scope.subscriptionId) {
        return yield* Effect.fail(transient);
      }
      const before = cursor?.cursorToken == null ? null : decodeGmailProgress(cursor.cursorToken);
      if (before === undefined) return yield* Effect.fail(transient);
      if (before?.window && before.window.openedAfterVersion > (cursor?.version ?? 0))
        return yield* Effect.fail(transient);
      const continuity = `${scope.processGeneration ?? ""}:${scope.version}:${scope.publishedGeneration ?? ""}`;
      // A second interruption can extend the frozen history end, but never
      // turns the already committed prefix into a separate occurrence.
      const startOfflineAfter =
        before && before.continuity !== continuity
          ? (before.window?.openedAfterVersion ?? cursor?.version)
          : undefined;
      // Each message can need a bounded metadata fallback as well as its
      // normal request. Stay below the shared 30s collector budget.
      const read = yield* sync(
        config,
        scope.hostScope.credentialScopeKey,
        before,
        Math.min(budget.maxFacts, 2),
        startOfflineAfter,
      ).pipe(Effect.mapError(providerError));
      const now = ObservationInstant.make(DateTime.formatIso(yield* DateTime.now));
      const facts: NormalizedObservationFactInput[] = [];
      if (read.mode === "incremental") {
        const keys = [...new Set(read.changes.map(({ id }) => gmailEntityKey(id)))];
        const known = new Set(
          keys.length === 0 ? [] : yield* knownMembers(scope.subscriptionId, keys),
        );
        for (const change of read.changes) {
          const entityKey = gmailEntityKey(change.id);
          const dedupeKey = "gmail-history:" + change.historyId + ":" + change.id;
          if (change.kind === "matched") {
            const state = presentState(change.message);
            const incoming =
              change.added &&
              !change.message.labels.some(
                (label) =>
                  label === "DRAFT" || label === "SENT" || label === "SPAM" || label === "TRASH",
              );
            known.add(entityKey);
            facts.push({
              dedupeKey,
              entityKey,
              occurredAt: now,
              summary: "Observed a Gmail message update",
              payload: incoming ? { ...state, messageAdded: true } : state,
              stateSnapshot: state,
            });
          } else if (known.delete(entityKey)) {
            // The removal of an unseen/nonmatching message is not a private fact
            // for this subscription and must not disclose an otherwise hidden ID.
            const state = { status: "removed" } as const;
            facts.push({
              dedupeKey,
              entityKey,
              occurredAt: now,
              summary: "A Gmail message no longer matches this subscription",
              payload: state,
              stateSnapshot: state,
            });
          }
        }
      }

      const expired = read.mode === "snapshot" && read.historyGap === "gmail_history_expired";
      const gap = expired
        ? {
            reason:
              "Gmail history anchor expired; a bounded snapshot cannot reconstruct the missed changes.",
            gapFromAt: null,
            gapThroughAt: now,
            detectedAt: now,
          }
        : null;
      const caughtUp = read.mode === "incremental" && read.caughtUp;
      const coverage = {
        subscriptionId: scope.subscriptionId,
        coverageMode: caughtUp ? ("full_catchup" as const) : ("latest_snapshot" as const),
        // Never promote partially fetched changes to a complete history span.
        coveredFromAt: caughtUp ? (cursor?.coveredThroughAt ?? null) : null,
        coveredThroughAt: caughtUp || read.mode === "snapshot" ? now : null,
      };
      const version = (cursor?.version ?? 0) + 1;
      const openedAfter =
        before?.window?.openedAfterVersion ?? (expired ? undefined : startOfflineAfter);
      return {
        subscriptionId: scope.subscriptionId,
        sourceKind,
        ...(openedAfter === undefined
          ? {}
          : {
              observedAfterCursorVersion: EntityVersion.make(openedAfter),
              offlineBatch: `gmail:v${openedAfter}`,
              offlineWindowState: expired
                ? ("invalidated" as const)
                : read.mode === "incremental" && read.next.window
                  ? ("open" as const)
                  : ("closed" as const),
            }),
        facts,
        nextCursor: {
          ...coverage,
          cursorToken: encodeGmailProgress({ ...read.next, continuity }),
          version: EntityVersion.make(version),
          historyGap: gap ?? cursor?.historyGap ?? null,
          syncedAt: now,
        },
        coverageInterval: {
          ...coverage,
          cursorVersion: Revision.make(version),
          intervalOrdinal: NonNegativeInt.make(0),
          historyGap: gap,
          recordedAt: now,
        },
        ...(gap === null ? {} : { historyGap: gap }),
        ...(read.mode !== "snapshot"
          ? {}
          : {
              baselineSnapshot: {
                baselineId: "gmail:" + read.next.start,
                capturedAt: now,
                replacesPriorBaseline: false,
                entities: read.changes.flatMap((change) =>
                  change.kind === "matched"
                    ? [
                        {
                          entityKey: gmailEntityKey(change.id),
                          observedAt: now,
                          state: presentState(change.message),
                        },
                      ]
                    : [],
                ),
              },
            }),
      };
    }),
  });
}

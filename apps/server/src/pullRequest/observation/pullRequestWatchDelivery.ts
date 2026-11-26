import {
  type CommandId,
  type MessageId,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2StoredEvent,
  type ProjectId,
  type ThreadId,
  type ThreadPullRequestKey,
  type ThreadPullRequestLink,
  type ThreadPullRequestWatch,
} from "@exodus/contracts";
import {
  type ObservationEvent,
  ObservationSubscriptionId,
} from "@exodus/contracts/exodus";
import * as DateTime from "effect/DateTime";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { SourceAuthorization } from "../../exodus/authorization/SourceAuthorization.ts";
import {
  createSubscriptionInTx,
  readCursorInTx,
  readSubscriptionInTx,
  notifyObservationCommitted,
  recordObservationFactInTx,
} from "../../exodus/observation/observationStore.ts";
import type { OrchestratorV2Error } from "../../orchestration-v2/commands/errors.ts";
import {
  combinePullRequestWatchWakes,
  type PullRequestWatchWake,
} from "../../orchestration-v2/policy/pullRequestWatch.ts";
import {
  normalizeThreadPullRequestKey,
  threadPullRequestKeyOf,
} from "../../sourceControl/threadPullRequests.ts";
import { pullRequestReadFilterKey, pullRequestReadScopeKey } from "../pullRequestSyncKey.ts";
import {
  readPullRequestWatchBinding,
  verifyAndRecordWakeAuthorization,
  type PullRequestWakeSuppression,
} from "./PullRequestWakeAuthorization.ts";

type NativeWake = PullRequestWatchWake & { readonly includesRemarks?: boolean };

export interface PullRequestWatchNotice {
  readonly target: {
    readonly thread: { readonly id: ThreadId; readonly projectId: ProjectId };
    readonly link: ThreadPullRequestLink;
    readonly watch: ThreadPullRequestWatch;
  };
  readonly next: ThreadPullRequestWatch | null;
  readonly endedWatch?: ThreadPullRequestWatch;
  readonly wake?: () => NativeWake;
  readonly payload: Schema.Json;
  readonly commentOnly?: boolean;
}

export const pullRequestWatchSyncEntry = ({
  target,
  next,
  endedWatch,
}: Omit<PullRequestWatchNotice, "payload" | "wake">) => ({
  host: normalizeThreadPullRequestKey(target.link).host,
  repository: target.link.repository,
  number: target.link.number,
  startedAt: target.watch.startedAt,
  watch: next,
  ...(target.watch.checksPending === undefined
    ? {}
    : { checksPendingBefore: target.watch.checksPending }),
  ...(endedWatch === undefined ? {} : { endedWatch }),
});

function watchSyncCommand(
  items: readonly [PullRequestWatchNotice, ...ReadonlyArray<PullRequestWatchNotice>],
  native: boolean,
  commandId: CommandId,
  messageId: MessageId,
): Extract<OrchestrationV2ServerCommand, { type: "thread.pull-request-watch.sync" }> {
  const [first, ...rest] = items;
  const wakes = native ? items.map(({ wake }) => wake?.()) : [];
  const definedWakes = wakes.flatMap((wake) => (wake === undefined ? [] : [wake]));
  const [firstWake, ...otherDefinedWakes] = definedWakes;
  const wake =
    firstWake === undefined
      ? undefined
      : {
          ...(otherDefinedWakes.length === 0
            ? firstWake
            : combinePullRequestWatchWakes([firstWake, ...otherDefinedWakes])),
          ...(wakes[0]?.includesRemarks === true ? { includesRemarks: true } : {}),
          ...(otherDefinedWakes.length === 0
            ? {}
            : {
                sections: [firstWake, ...otherDefinedWakes].map(({ text, notification }) => ({
                  text,
                  outcome: notification.outcome,
                  summary: notification.summary,
                })),
              }),
          messageId,
        };
  return {
    type: "thread.pull-request-watch.sync",
    commandId,
    threadId: first.target.thread.id,
    ...pullRequestWatchSyncEntry(first),
    ...(rest.length === 0
      ? {}
      : {
          others: rest.map((item, index) => ({
            ...pullRequestWatchSyncEntry(item),
            ...(wakes[index + 1]?.includesRemarks === true ? { includesRemarks: true } : {}),
          })),
        }),
    ...(wake === undefined ? {} : { wake }),
  };
}

const recordPullRequestWatchFactsInTx = Effect.fnUntraced(function* (input: {
  readonly subscriptionId: ObservationSubscriptionId;
  readonly projectId: ProjectId;
  readonly now: string;
  readonly updates: ReadonlyArray<{
    readonly key: ThreadPullRequestKey;
    readonly eventKey: string;
    readonly payload: Schema.Json;
  }>;
}) {
  const { subscriptionId, projectId, now, updates } = input;
  const subscription =
    (yield* readSubscriptionInTx(subscriptionId)) ??
    (yield* createSubscriptionInTx({
      subscriptionId,
      sourceKind: "pull_request",
      targetKey: "pull-request-watches",
      credentialScopeKey: pullRequestReadScopeKey({ projectId }),
      filterDigest: pullRequestReadFilterKey({ operation: "activity" }),
      ownerKind: "project",
      ownerId: projectId,
      projectId,
      exclusiveBotId: null,
      schedule: null,
      nextDueAt: null,
      status: "active",
      createdAt: now,
      updatedAt: now,
    }));
  const events: ObservationEvent[] = [];
  for (const update of updates) {
    const cursor = yield* readCursorInTx(subscriptionId);
    const result = yield* recordObservationFactInTx({
      subscriptionId,
      expectedSubscriptionVersion: subscription.version,
      dedupeKey: update.eventKey,
      occurredAt: now,
      receivedAt: now,
      relayReceivedAt: null,
      summaryTitle: `Pull request #${update.key.number} changed`,
      payload: { pullRequest: threadPullRequestKeyOf(update.key), update: update.payload },
      createdAt: now,
      cursor: {
        expectedVersion: cursor?.version ?? null,
        cursorValue: now,
        coverageMode: "latest_snapshot",
        coveredFromAt: now,
        coveredThroughAt: now,
        gapReason: null,
        lastSyncAt: now,
      },
      notificationView: true,
    });
    events.push(result.event);
  }
  return events;
})
export class PullRequestWatchFactBatch extends Context.Reference<{
  readonly commandId: CommandId;
  readonly items: readonly PullRequestWatchNotice[];
} | undefined>("@exodus/server/pullRequest/PullRequestWatchFactBatch", {
  defaultValue: () => undefined,
}) {}

export const writePullRequestWatchFactsInTx = Effect.fn("PullRequestWatchDelivery.recordFacts")(
  function* (
    events: readonly OrchestrationV2DomainEvent[],
    items: readonly PullRequestWatchNotice[],
  ) {
    const first = items[0];
    if (first === undefined) return;
    const { projectId } = first.target.thread;
    const now = DateTime.formatIso(yield* DateTime.now);
    const updates = items.flatMap(({ target, payload }) => {
      const key = normalizeThreadPullRequestKey(target.link);
      const recorded = events.find(
        (event) => event.type === "thread.pull-request-link-updated" &&
          threadPullRequestKeyOf(event.payload) === threadPullRequestKeyOf(key),
      );
      return recorded === undefined ? [] : [{ key, payload, eventKey: recorded.id }];
    });
    if (updates.length === 0) return;
    yield* recordPullRequestWatchFactsInTx({
      subscriptionId: ObservationSubscriptionId.make(`pull-request-watches:${projectId}`),
      projectId,
      now,
      updates,
    });
  },
);

export const dispatchPullRequestWatchBatch = Effect.fn("PullRequestWatchDelivery.dispatch")(
  function* (input: {
    readonly items: readonly [PullRequestWatchNotice, ...ReadonlyArray<PullRequestWatchNotice>];
    readonly commandId: CommandId;
    readonly messageId: MessageId;
    readonly dispatch: (
      command: ReturnType<typeof watchSyncCommand>,
    ) => Effect.Effect<{ readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent> }, OrchestratorV2Error>;
    readonly sql: SqlClient.SqlClient | undefined;
    readonly authorization: SourceAuthorization["Service"] | undefined;
    readonly onSuppressed: (suppression: PullRequestWakeSuppression) => Effect.Effect<void>;
  }) {
    const { items, commandId, sql, authorization } = input;
    const first = items[0];
    const { id: threadId, projectId } = first.target.thread;
    const binding =
      sql === undefined ? undefined : yield* readPullRequestWatchBinding(sql, threadId);
    const hasWake = items.some((item) => item.wake !== undefined);
    const decision =
      binding === undefined && hasWake
        ? yield* verifyAndRecordWakeAuthorization({
            threadId,
            projectId,
            pullRequestKey: threadPullRequestKeyOf(first.target.link),
            authorization,
            sql,
            onSuppressed: input.onSuppressed,
          })
        : undefined;
    const command = watchSyncCommand(
      items,
      decision?.allowed === true && decision.subject === "native",
      commandId,
      input.messageId,
    );
    const dispatch = input.dispatch(command).pipe(
      Effect.provideService(PullRequestWatchFactBatch, { commandId, items }),
    );
    const withAuth =
      authorization === undefined
        ? dispatch
        : Effect.provideService(dispatch, SourceAuthorization, authorization);
    const { storedEvents } = yield* sql === undefined
      ? withAuth
      : Effect.provideService(withAuth, SqlClient.SqlClient, sql);
    yield* notifyObservationCommitted;
    return storedEvents.some(
      ({ event }) => event.type === "message.updated" && event.payload.id === input.messageId,
    );
  },
);

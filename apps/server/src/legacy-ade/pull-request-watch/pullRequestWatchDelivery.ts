import {
  ObservationSubscriptionId,
  type CommandId,
  type MessageId,
  type ProjectId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2ServerCommand,
  OrchestrationV2DomainEvent,
  OrchestrationV2StoredEvent,
} from "@exodus/contracts/execution";
import type {
  ThreadPullRequestKey,
  ThreadPullRequestLink,
  ThreadPullRequestWatch,
} from "@exodus/contracts/workspace";
import { BUILTIN_OBSERVATION_SOURCE_KINDS } from "@exodus/observation-core/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import { recordObservationThroughSinkInTx } from "../../observation/fact-sink/observationCommit.ts";
import {
  createSubscriptionInTx,
  readSubscriptionInTx,
} from "../../observation/truth/observationStore.ts";
import type { OrchestratorV2Error } from "../../execution/engine/commands/router/errors.ts";
import { PullRequestWatchFactBatch } from "./pullRequestWatchFacts.ts";
import {
  combinePullRequestWatchWakes,
  type PullRequestWatchWake,
} from "./pullRequestWatch.ts";
import {
  normalizeThreadPullRequestKey,
  threadPullRequestKeyOf,
} from "../../workspace/source-control/forge/threadPullRequests.ts";
import { pullRequestReadFilterKey, pullRequestReadScopeKey } from "../../workspace/source-control/pull-request/core/pullRequestSyncKey.ts";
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

function buildWatchSyncCommand(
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

const appendWatchObservationsInTx = Effect.fn("PullRequestWatchDelivery.appendFacts")(function* (
  projectId: ProjectId,
  updates: ReadonlyArray<{
    readonly key: ThreadPullRequestKey;
    readonly eventKey: string;
    readonly payload: Schema.Json;
  }>,
) {
  const subscriptionId = ObservationSubscriptionId.make(`pull-request-watches:${projectId}`);
  const now = DateTime.formatIso(yield* DateTime.now);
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
  for (const update of updates) {
    yield* recordObservationThroughSinkInTx({
      subscription,
      sourceKind: BUILTIN_OBSERVATION_SOURCE_KINDS.pullRequest,
      fact: {
        dedupeKey: update.eventKey,
        occurredAt: now,
        receivedAt: now,
        summary: `Pull request #${update.key.number} changed`,
        payload: { pullRequest: threadPullRequestKeyOf(update.key), update: update.payload },
      },
      now,
      cursorValue: now,
      coverage: {
        coverageMode: "latest_snapshot",
        coveredFromAt: now,
        coveredThroughAt: now,
        historyGap: null,
      },
      notificationView: true,
    }).pipe(Effect.catchTags({
      subscription_not_found: () => Effect.fail({ _tag: "ObservationWriteConflict", message: "PR watch subscription is unavailable" } as const),
      subscription_inactive: () => Effect.fail({ _tag: "ObservationWriteConflict", message: "PR watch subscription is inactive" } as const),
      cursor_version_conflict: () => Effect.fail({ _tag: "ObservationWriteConflict", message: "PR watch cursor changed" } as const),
      unsupported_source_kind: () => Effect.fail({ _tag: "ObservationWriteConflict", message: "PR watch source is unsupported" } as const),
      internal_fault: () => Effect.fail({ _tag: "ObservationWriteConflict", message: "PR watch fact commit failed" } as const),
    }));
  }
});

export const writePullRequestWatchFactsInTx = Effect.fn("PullRequestWatchDelivery.recordFacts")(
  function* (
    events: readonly OrchestrationV2DomainEvent[],
    { projectId, items }: PullRequestWatchFactBatch,
    notifyCommitted: Effect.Effect<void>,
  ) {
    const updates = items.flatMap(({ key, payload }) => {
      const recorded = events.find(
        (event) =>
          event.type === "thread.pull-request-link-updated" &&
          threadPullRequestKeyOf(event.payload) === threadPullRequestKeyOf(key),
      );
      return recorded === undefined ? [] : [{ key, payload, eventKey: recorded.id }];
    });
    if (updates.length === 0) return;
    const sql = yield* SqlClient.SqlClient;
    yield* appendWatchObservationsInTx(projectId, updates);
    yield* sql.afterCommit(notifyCommitted);
  },
);

export const dispatchPullRequestWatchBatch = Effect.fn("PullRequestWatchDelivery.dispatch")(
  function* (input: {
    readonly items: readonly [PullRequestWatchNotice, ...ReadonlyArray<PullRequestWatchNotice>];
    readonly commandId: CommandId;
    readonly messageId: MessageId;
    readonly dispatch: (
      command: ReturnType<typeof buildWatchSyncCommand>,
    ) => Effect.Effect<
      { readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent> },
      OrchestratorV2Error
    >;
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
    const decision = hasWake
      ? yield* verifyAndRecordWakeAuthorization({
          threadId,
          projectId,
          pullRequestKey: threadPullRequestKeyOf(first.target.link),
          authorization,
          sql,
          onSuppressed: input.onSuppressed,
        })
      : undefined;
    const command = buildWatchSyncCommand(
      items,
      binding === undefined && decision?.allowed === true && decision.subject === "native",
      commandId,
      input.messageId,
    );
    const dispatch = input.dispatch(command).pipe(
      Effect.provideService(PullRequestWatchFactBatch, {
        commandId,
        projectId,
        items: items.map(({ target, payload, commentOnly }) => ({
          key: normalizeThreadPullRequestKey(target.link),
          payload,
          commentOnly: commentOnly === true,
        })),
      }),
    );
    const withAuth =
      authorization === undefined
        ? dispatch
        : Effect.provideService(dispatch, SourceAuthorization, authorization);
    const { storedEvents } = yield* (
      sql === undefined ? withAuth : Effect.provideService(withAuth, SqlClient.SqlClient, sql)
    );
    return storedEvents.some(
      ({ event }) => event.type === "message.updated" && event.payload.id === input.messageId,
    );
  },
);

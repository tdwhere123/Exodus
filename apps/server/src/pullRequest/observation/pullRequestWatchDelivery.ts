import {
  type CommandId,
  type MessageId,
  type OrchestrationV2ServerCommand,
  type ProjectId,
  type ThreadId,
  type ThreadPullRequestKey,
  type ThreadPullRequestLink,
  type ThreadPullRequestWatch,
} from "@exodus/contracts";
import {
  ObservationDeliveryId,
  type ObservationEvent,
  ObservationSubscriptionId,
} from "@exodus/contracts/exodus";
import * as DateTime from "effect/DateTime";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { SourceAuthorization } from "../../exodus/authorization/SourceAuthorization.ts";
import { readCurrentMainBindingInTx } from "../../exodus/main/mainStore.ts";
import {
  admitObservationMain,
  encodeObservationWake,
  type ObservationExecutionAdmission,
} from "../../exodus/observation/observationExecution.ts";
import {
  createSubscriptionInTx,
  readCursorInTx,
  readSubscriptionInTx,
  recordDeliveryInTx,
  recordObservationFactInTx,
} from "../../exodus/observation/observationStore.ts";
import type { OrchestratorV2Shape } from "../../orchestration-v2/commands/Orchestrator.ts";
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

type WatchBinding = NonNullable<Effect.Success<ReturnType<typeof readPullRequestWatchBinding>>>;
type MainAdmission = (typeof ObservationExecutionAdmission.Service)["main"];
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
  const [firstWake, ...otherWakes] = wakes;
  const sections = otherWakes.flatMap((wake) => (wake === undefined ? [] : [wake]));
  const wake =
    firstWake === undefined
      ? undefined
      : {
          ...(sections.length === 0
            ? firstWake
            : combinePullRequestWatchWakes([firstWake, ...sections])),
          ...(firstWake.includesRemarks === true ? { includesRemarks: true } : {}),
          ...(sections.length === 0
            ? {}
            : {
                sections: [firstWake, ...sections].map(({ text, notification }) => ({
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
            ...(otherWakes[index]?.includesRemarks === true ? { includesRemarks: true } : {}),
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
});

const deliverPullRequestWatchUpdate = Effect.fn("PullRequestWatchDelivery.deliver")(
  function* (input: {
    readonly binding: WatchBinding;
    readonly threadId: ThreadId;
    readonly projectId: ProjectId;
    readonly commandId: string;
    readonly updates: ReadonlyArray<{
      readonly key: ThreadPullRequestKey;
      readonly eventKey: string;
      readonly payload: Schema.Json;
    }>;
    readonly main: MainAdmission;
    readonly suppressionReason: string | null;
    readonly wakeAdmission: "main" | "none";
  }) {
    if (
      (input.binding.projectId !== null && input.binding.projectId !== input.projectId) ||
      input.updates.length === 0
    )
      return;
    const sql = yield* SqlClient.SqlClient;
    const now = DateTime.formatIso(yield* DateTime.now);
    const projectId = input.projectId;
    // Watches in one project use the same host scope and can share one batch of source references.
    const subscriptionId = ObservationSubscriptionId.make(`pull-request-watches:${projectId}`);
    const deliveryId = ObservationDeliveryId.make(input.commandId);
    const claim = yield* sql.withTransaction(
      Effect.gen(function* () {
        const events = yield* recordPullRequestWatchFactsInTx({
          subscriptionId,
          projectId,
          now,
          updates: input.updates,
        });
        if (input.wakeAdmission !== "main") return;
        const live = yield* readPullRequestWatchBinding(sql, input.threadId);
        const binding = yield* readCurrentMainBindingInTx(input.binding.conversationId);
        const authorizedMain =
          live !== undefined &&
          live.status === "valid" &&
          live.kind === "bot_main" &&
          live.bindingId === input.binding.bindingId &&
          live.botId === input.binding.botId &&
          (live.projectId === null || live.projectId === projectId) &&
          binding !== undefined &&
          binding.status === "valid" &&
          binding.bindingId === live.bindingId &&
          binding.botId === live.botId &&
          binding.threadId === input.threadId;
        const reason =
          input.suppressionReason ??
          (!authorizedMain
            ? "The watched thread is no longer the authorized Main binding"
            : input.main === undefined
              ? "Main admission is unavailable"
              : null);
        const eventIds = events.map(({ eventId }) => eventId);
        const sourceRefs = events.map(({ sourceRef }) => sourceRef);
        const inserted = yield* recordDeliveryInTx({
          deliveryId,
          subscriptionId,
          ruleId: null,
          channel: "bot_wake",
          coalesceKey: deliveryId,
          eventIds,
          sourceRefs,
          status: reason === null ? "unknown" : "denied_auth",
          executionRef: null,
          reason: reason ?? "Native admission outcome is unsettled",
          createdAt: now,
          updatedAt: now,
        });
        if (!inserted || reason !== null || binding === undefined) return;
        const text = yield* encodeObservationWake({
          subscriptionId,
          eventIds,
          sourceRefs,
          summaryTitle: "Pull request watch updates",
          coverageMode: "latest_snapshot",
          occurredAt: now,
        });
        return { binding, text };
      }),
    );
    if (claim === undefined || input.main === undefined) return;
    return yield* admitObservationMain(input.main, deliveryId, claim.binding, claim.text);
  },
);

export const dispatchPullRequestWatchBatch = Effect.fn("PullRequestWatchDelivery.dispatch")(
  function* (input: {
    readonly items: readonly [PullRequestWatchNotice, ...ReadonlyArray<PullRequestWatchNotice>];
    readonly commandId: CommandId;
    readonly messageId: MessageId;
    readonly dispatch: OrchestratorV2Shape["dispatch"];
    readonly sql: SqlClient.SqlClient | undefined;
    readonly authorization: SourceAuthorization["Service"] | undefined;
    readonly main: MainAdmission;
    readonly onSuppressed: (suppression: PullRequestWakeSuppression) => Effect.Effect<void>;
  }) {
    const { items, commandId, sql, authorization } = input;
    const first = items[0];
    const { id: threadId, projectId } = first.target.thread;
    const binding =
      sql === undefined ? undefined : yield* readPullRequestWatchBinding(sql, threadId);
    const wantsWake = first.wake !== undefined;
    const decision = wantsWake
      ? yield* verifyAndRecordWakeAuthorization({
          threadId,
          projectId,
          pullRequestKey: threadPullRequestKeyOf(first.target.link),
          authorization,
          sql,
          onSuppressed: input.onSuppressed,
        })
      : undefined;
    const includeNativeWake =
      wantsWake && decision?.allowed === true && binding?.kind !== "bot_main";
    const command = watchSyncCommand(items, includeNativeWake, commandId, input.messageId);
    const dispatch = input.dispatch(command);
    const withAuth =
      authorization === undefined
        ? dispatch
        : Effect.provideService(dispatch, SourceAuthorization, authorization);
    const { storedEvents } = yield* sql === undefined
      ? withAuth
      : Effect.provideService(withAuth, SqlClient.SqlClient, sql);
    if (sql === undefined || binding === undefined) return command.wake !== undefined;

    const updates = items.flatMap(({ target, payload }) => {
      const key = normalizeThreadPullRequestKey(target.link);
      const committed = storedEvents.find(
        ({ event }) =>
          event.type === "thread.pull-request-link-updated" &&
          threadPullRequestKeyOf(event.payload) === threadPullRequestKeyOf(key),
      );
      return committed === undefined ? [] : [{ key, payload, eventKey: committed.event.id }];
    });
    const suppressionReason = !wantsWake
      ? null
      : decision === undefined
        ? "Wake authorization was not evaluated"
        : !decision.allowed
          ? decision.reason
          : decision.subject === "exodus" || includeNativeWake
            ? null
            : "The watch binding changed";
    // The baseline has committed. A delivery fault must not trigger the split-command retry.
    const admitted = yield* deliverPullRequestWatchUpdate({
      binding,
      threadId,
      projectId,
      commandId,
      updates,
      main: input.main,
      suppressionReason,
      wakeAdmission: wantsWake && binding.kind === "bot_main" ? "main" : "none",
    }).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.provideService(SqlClient.SafeIntegers, false),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("pull request watch delivery failed", { threadId, cause }),
      ),
    );
    return command.wake !== undefined || admitted != null;
  },
);

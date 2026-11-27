import {
  isProviderNativeSubagentThread,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Notification,
  type OrchestrationV2Run,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import type { ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import {
  ThreadLinkedPullRequest,
  type PullRequestWatchUntil,
  type ThreadPullRequestLink,
  type ThreadPullRequestWatch,
} from "@exodus/contracts/workspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as SourceAuthorization from "../../../../access/disclosure/SourceAuthorization.ts";
import * as PullRequestSharedObservation from "../../../../workspace/source-control/pull-request/observation/PullRequestSharedObservation.ts";
import {
  readPullRequestWatchBinding,
  verifyAndRecordWakeAuthorization,
} from "../../../../legacy-ade/pull-request-watch/PullRequestWakeAuthorization.ts";
import {
  legacyThreadPullRequestKey,
  normalizeThreadPullRequestKey,
  threadPullRequestKeyOf,
  threadPullRequestKeysEqual,
  threadPullRequestsOf,
} from "../../../../workspace/source-control/forge/threadPullRequests.ts";
import type { PendingOrchestrationEffectV2 } from "../../journal/EffectOutbox.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import {
  combinePullRequestWatchWakes,
  type PullRequestWatchWake,
} from "../../../../legacy-ade/pull-request-watch/pullRequestWatch.ts";
import {
  OrchestratorDispatchError,
  OrchestratorProjectionError,
  type OrchestratorV2Error,
} from "../router/errors.ts";

export type MonitorPullRequestStamp = NonNullable<
  Extract<OrchestrationV2Notification["source"], { readonly kind: "monitor" }>["pullRequest"]
>;

export const threadPullRequestLinksEqual = Schema.toEquivalence(
  Schema.NullOr(ThreadLinkedPullRequest),
);

export function withPullRequestWatch(
  link: ThreadPullRequestLink,
  watch: ThreadPullRequestWatch | undefined,
): ThreadPullRequestLink {
  const { watch: previous, endedWatch, ...rest } = link;
  if (watch !== undefined) return { ...rest, watch };
  const ended = previous ?? endedWatch;
  return ended === undefined ? rest : { ...rest, endedWatch: ended };
}

export function withUntil(
  watch: ThreadPullRequestWatch,
  until: PullRequestWatchUntil | undefined,
): ThreadPullRequestWatch {
  if (until === undefined || until === (watch.until ?? "checks")) return watch;
  if (until === "merged") return { ...watch, until };
  const { until: _checks, ...rest } = watch;
  return rest;
}

export const withoutChecksAnswer = ({
  checksPending: _answer,
  ...watch
}: ThreadPullRequestWatch): ThreadPullRequestWatch => watch;

export function syncedPullRequestWatch(
  existing: ThreadPullRequestWatch | undefined,
  command: {
    readonly watch: ThreadPullRequestWatch | null;
    readonly checksPendingBefore?: boolean | undefined;
  },
): ThreadPullRequestWatch | undefined {
  if (command.watch === null) return undefined;
  // Only the agent sets `until`, so a read in flight keeps what the watch has now.
  const watch = withUntil(command.watch, existing?.until ?? "checks");
  // A push cleared the answer while this read was in flight, so its answer is the old head's.
  if (command.checksPendingBefore === undefined || existing?.checksPending !== undefined) {
    return watch;
  }
  return withoutChecksAnswer(watch);
}

export function legacyPullRequestLink(
  thread: OrchestrationV2AppThread,
  linked: ThreadLinkedPullRequest,
  now: DateTime.Utc,
): ThreadPullRequestLink {
  const key = legacyThreadPullRequestKey(linked);
  const existing = threadPullRequestsOf(thread).find((link) =>
    threadPullRequestKeysEqual(link, key),
  );
  return withPullRequestWatch(
    {
      ...key,
      url: linked.url,
      source: "manual",
      linkedAt: DateTime.formatIso(now),
      snapshot: null,
      stack: null,
      ...(existing?.repositoryWebUrl !== undefined && {
        repositoryWebUrl: existing.repositoryWebUrl,
      }),
      ...(existing?.endedWatch && { endedWatch: existing.endedWatch }),
    },
    existing?.watch,
  );
}

export function withLegacyLinkedPullRequest(
  thread: OrchestrationV2AppThread,
  linkedPullRequest: ThreadLinkedPullRequest | null,
  now: DateTime.Utc,
): Pick<OrchestrationV2AppThread, "linkedPullRequest" | "pullRequests"> {
  const matchesPrevious = (link: ThreadPullRequestLink) =>
    Boolean(
      thread.linkedPullRequest &&
      threadPullRequestKeysEqual(link, legacyThreadPullRequestKey(thread.linkedPullRequest)),
    );
  const matchesNext = (link: ThreadPullRequestLink) =>
    Boolean(
      linkedPullRequest &&
      threadPullRequestKeysEqual(link, legacyThreadPullRequestKey(linkedPullRequest)),
    );
  return {
    linkedPullRequest,
    pullRequests: [
      ...threadPullRequestsOf(thread).filter(
        (link) => !matchesPrevious(link) && !matchesNext(link),
      ),
      ...(linkedPullRequest ? [legacyPullRequestLink(thread, linkedPullRequest, now)] : []),
    ],
  };
}

export function pullRequestSnapshotEndsWatch(
  snapshot: ThreadPullRequestLink["snapshot"],
  watchStartedAt: ThreadPullRequestWatch["startedAt"],
): boolean {
  return (
    snapshot?.state === "merged" ||
    // A restarted watch can see a closed snapshot from before the PR reopened.
    (snapshot?.state === "closed" &&
      DateTime.isGreaterThanOrEqualTo(
        DateTime.makeUnsafe(snapshot.syncedAt),
        DateTime.makeUnsafe(watchStartedAt),
      ))
  );
}

export function monitorPullRequestStamps(
  source: OrchestrationV2Notification["source"] | undefined,
): ReadonlyArray<MonitorPullRequestStamp> {
  if (source?.kind !== "monitor" || source.pullRequest === undefined) return [];
  return [source.pullRequest, ...(source.otherPullRequests ?? [])];
}

export function isStalePullRequestWatchStamp(
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "messages">,
  stamp: MonitorPullRequestStamp,
): boolean {
  const link = threadPullRequestsOf(projection.thread).find(
    (candidate) =>
      candidate.source !== "stack-dismissed" && threadPullRequestKeysEqual(candidate, stamp),
  );
  if (link === undefined) return true;
  if (stamp.watchEnded === true) {
    // The final notice outlives its watch, but a replacement watch supersedes it.
    const latestWatch = link.watch ?? link.endedWatch;
    return latestWatch?.startedAt !== stamp.watchStartedAt;
  }
  if (link.watch === undefined) {
    // A watch the server ended with a final notice still owes the wakes it queued before it.
    const endedWithNotice = projection.messages.some((message) =>
      monitorPullRequestStamps(message.notification?.source).some(
        (ending) =>
          ending.watchEnded === true &&
          ending.watchStartedAt === stamp.watchStartedAt &&
          threadPullRequestKeysEqual(ending, stamp),
      ),
    );
    return (
      !endedWithNotice ||
      link.endedWatch?.startedAt !== stamp.watchStartedAt ||
      pullRequestSnapshotEndsWatch(link.snapshot, stamp.watchStartedAt)
    );
  }
  return (
    link.watch.startedAt !== stamp.watchStartedAt ||
    (stamp.headSha !== null && link.watch.headSha !== stamp.headSha) ||
    pullRequestSnapshotEndsWatch(link.snapshot, link.watch.startedAt)
  );
}

export function isStalePullRequestWatchWake(
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "messages">,
  run: OrchestrationV2Run,
): boolean {
  const stamps = monitorPullRequestStamps(
    projection.messages.find((message) => message.id === run.userMessageId)?.notification?.source,
  );
  return (
    stamps.length > 0 && stamps.every((stamp) => isStalePullRequestWatchStamp(projection, stamp))
  );
}

function withoutSection({ section: _, ...stamp }: MonitorPullRequestStamp) {
  return stamp;
}

/**
 * A queued wake covering several pull requests, rebuilt from the ones still current, or
 * undefined when it needs no change.
 */
export function currentPullRequestWatchWake(
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "messages">,
  run: OrchestrationV2Run,
): OrchestrationV2ConversationMessage | undefined {
  const message = projection.messages.find((candidate) => candidate.id === run.userMessageId);
  const stamps = monitorPullRequestStamps(message?.notification?.source);
  if (message === undefined || stamps.length < 2) return undefined;
  const current = stamps.filter((stamp) => !isStalePullRequestWatchStamp(projection, stamp));
  const [first, ...rest] = current;
  if (first === undefined || rest.length === stamps.length - 1) return undefined;
  const sections = current.flatMap(({ section }) => (section === undefined ? [] : [section]));
  if (sections.length !== current.length) return undefined;
  const wake = combinePullRequestWatchWakes(
    sections.map(({ text, outcome, summary }) => ({
      text,
      notification: { source: { kind: "monitor" }, outcome, summary },
    })) as [PullRequestWatchWake, ...Array<PullRequestWatchWake>],
  );
  return {
    ...message,
    text: wake.text,
    notification: {
      ...wake.notification,
      source: {
        kind: "monitor",
        pullRequest: rest.length === 0 ? withoutSection(first) : first,
        ...(rest.length === 0 ? {} : { otherPullRequests: rest }),
      },
    },
  };
}

type WatchSyncCommand = Extract<
  OrchestrationV2ServerCommand,
  { readonly type: "thread.pull-request-watch.sync" }
>;

function watchSyncEntries(command: WatchSyncCommand, thread: OrchestrationV2AppThread) {
  const { others = [], wake, ...primary } = command;
  const links = threadPullRequestsOf(thread);
  return [
    { ...primary, includesRemarks: wake?.includesRemarks },
    ...others.map((other) => ({
      type: primary.type,
      commandId: primary.commandId,
      threadId: primary.threadId,
      ...other,
    })),
  ].map((entry) => {
    const key = normalizeThreadPullRequestKey(entry);
    const link = links.find(
      (candidate) =>
        candidate.source !== "stack-dismissed" && threadPullRequestKeysEqual(candidate, key),
    );
    return { entry, key, link };
  });
}

export interface PullRequestLinkCommandDeps {
  readonly projectionStore: ProjectionStoreV2["Service"];
  readonly dispatchWatchSyncMutation: (
    command: WatchSyncCommand,
    thread: OrchestrationV2AppThread,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) => Effect.Effect<void, OrchestratorV2Error>;
  readonly dispatchMessage: (
    command: Extract<OrchestrationV2ServerCommand, { readonly type: "message.dispatch" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) => Effect.Effect<unknown, OrchestratorV2Error>;
}

const authorizePullRequestWakeDispatch = Effect.fn(
  "orchestrationV2.dispatch.authorizePullRequestWatchWake",
)(function* (input: {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly pullRequestKey: string;
}) {
  const authorization = Option.getOrUndefined(
    yield* Effect.serviceOption(SourceAuthorization.SourceAuthorization),
  );
  const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
  if (sql === undefined) return "unavailable" as const;
  if ((yield* readPullRequestWatchBinding(sql, input.threadId)) !== undefined)
    return "exodus" as const;
  const observation = Option.getOrUndefined(
    yield* Effect.serviceOption(PullRequestSharedObservation.PullRequestSharedObservation),
  );
  const decision = yield* verifyAndRecordWakeAuthorization({
    threadId: input.threadId,
    projectId: input.projectId,
    pullRequestKey: input.pullRequestKey,
    authorization,
    sql,
    ...(observation === undefined ? {} : { onSuppressed: observation.recordWakeSuppression }),
  });
  return decision.allowed ? decision.subject : "suppressed";
});

export function makePullRequestLinkCommands(deps: PullRequestLinkCommandDeps) {
  const { projectionStore, dispatchWatchSyncMutation, dispatchMessage } = deps;

  // Recheck under the lock after reading the host. Record the watch first so wake events carry it.
  const dispatchPullRequestWatchSync = Effect.fn("orchestrationV2.dispatch.pullRequestWatchSync")(
    function* (
      command: WatchSyncCommand,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
      effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
    ) {
      const thread = yield* projectionStore
        .getThread(command.threadId)
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
          ),
        );
      const { wake } = command;
      const entries = watchSyncEntries(command, thread);
      const inactive =
        thread.archivedAt !== null ||
        thread.settledOverride === "settled" ||
        thread.settledAt !== null ||
        isProviderNativeSubagentThread(thread);
      // An idle thread dispatches immediately, bypassing queued-wake validation.
      const outdated = entries.map(
        ({ entry, link }) =>
          wake?.notification.source.kind === "monitor" &&
          entry.watch !== null &&
          pullRequestSnapshotEndsWatch(link?.snapshot ?? null, entry.startedAt),
      );
      if (
        entries.some(({ entry, link }) => link?.watch?.startedAt !== entry.startedAt) ||
        (wake && inactive) ||
        // One wake cannot drop the news of just some of its pull requests; the sender splits it.
        (entries.length > 1 && outdated.some(Boolean))
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "The pull request watch ended or its thread settled while it was read.",
        });
      }
      const decision =
        wake === undefined
          ? undefined
          : yield* authorizePullRequestWakeDispatch({
              threadId: command.threadId,
              projectId: thread.projectId,
              pullRequestKey: entries.map(({ key }) => threadPullRequestKeyOf(key)).join(","),
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestratorDispatchError({
                    commandId: command.commandId,
                    commandType: command.type,
                    cause,
                  }),
              ),
            );
      if (decision === "exodus" || decision === "unavailable") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause:
            decision === "exodus"
              ? "An Exodus pull request watch wake requires formal admission."
              : "Pull request watch binding authorization is unavailable.",
        });
      }
      for (const { entry } of entries) {
        const { includesRemarks: _, ...mutation } = entry;
        yield* dispatchWatchSyncMutation(mutation, thread, events);
      }
      if (wake === undefined || outdated[0] || decision !== "native") return;
      const { sections, ...wakeMessage } = wake;
      const stamps = entries.map(({ entry, key }, index) => ({
        ...key,
        watchStartedAt: entry.startedAt,
        headSha: entry.includesRemarks === true ? null : (entry.watch?.headSha ?? null),
        ...(entry.watch === null ? { watchEnded: true } : {}),
        ...(entries.length > 1 && sections?.[index] !== undefined
          ? { section: sections[index] }
          : {}),
      }));
      yield* dispatchMessage(
        {
          type: "message.dispatch",
          commandId: command.commandId,
          threadId: command.threadId,
          messageId: wakeMessage.messageId,
          text: wakeMessage.text,
          notification: {
            ...wakeMessage.notification,
            source:
              wake.notification.source.kind === "monitor"
                ? {
                    kind: "monitor",
                    pullRequest: stamps[0]!,
                    ...(stamps.length > 1 ? { otherPullRequests: stamps.slice(1) } : {}),
                  }
                : wake.notification.source,
          },
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
        },
        events,
        effects,
      );
    },
  );

  return { dispatchPullRequestWatchSync };
}

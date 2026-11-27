import {
  isProviderNativeSubagentThread,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ServerCommand,
} from "@exodus/contracts/execution";
import {
  threadIssueKeysEqual,
  type ThreadPullRequestLink,
  type ThreadPullRequestWatch,
} from "@exodus/contracts/workspace";
import { latestExecutedRun } from "@exodus/shared/orchestrationV2ThreadError";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Ref from "effect/Ref";

import {
  legacyThreadPullRequestKey,
  normalizeThreadPullRequestKey,
  threadPullRequestKeysEqual,
  threadPullRequestsOf,
  visibleThreadPullRequests,
} from "../../../../workspace/source-control/forge/threadPullRequests.ts";
import type { EventSinkV2Shape } from "../../commit/EventSink.ts";
import type { ProjectStoreV2 } from "../../../../workspace/project/store/ProjectStore.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import { emitCommandEvent } from "../router/context.ts";
import {
  mapDispatchError,
  mapProjectionError,
  OrchestratorDispatchError,
  OrchestratorSubagentThreadReadOnlyError,
} from "../router/errors.ts";
import {
  syncedPullRequestWatch,
  threadPullRequestLinksEqual,
  withLegacyLinkedPullRequest,
  withPullRequestWatch,
  withoutChecksAnswer,
  withUntil,
} from "./pullRequestLinks.ts";

export type ThreadLinkMutationCommand = Extract<
  OrchestrationV2ServerCommand,
  {
    readonly type:
      | "thread.pull-request.link"
      | "thread.pull-request.unlink"
      | "thread.pull-request-link.sync"
      | "thread.issue.link"
      | "thread.issue.unlink"
      | "thread.pull-request.watch"
      | "thread.pull-request-watch.sync"
      | "thread.pull-request-watch.checks-reopen"
      | "thread.pull-request.sync";
  }
>;

const rejectDispatch = (
  command: Pick<OrchestrationV2ServerCommand, "commandId" | "type">,
  cause: string,
) =>
  new OrchestratorDispatchError({
    commandId: command.commandId,
    commandType: command.type,
    cause,
  });

function applyPullRequestLinkMutation(
  thread: OrchestrationV2AppThread,
  command: Extract<
    ThreadLinkMutationCommand,
    {
      readonly type:
        | "thread.pull-request.link"
        | "thread.pull-request.unlink"
        | "thread.pull-request-link.sync";
    }
  >,
  now: DateTime.Utc,
): OrchestrationV2AppThread {
  const key = normalizeThreadPullRequestKey(command);
  const links = threadPullRequestsOf(thread);
  const existing = links.find((link) => threadPullRequestKeysEqual(link, key));
  let pullRequests = links;
  if (command.type === "thread.pull-request.link") {
    const undismisses =
      existing?.source === "stack-dismissed" &&
      command.source !== "stack" &&
      command.source !== "stack-dismissed";
    if (existing && !undismisses) return thread;
    const link = existing
      ? {
          ...existing,
          source: command.source,
          url: command.url,
          ...(command.repositoryWebUrl !== undefined && {
            repositoryWebUrl: command.repositoryWebUrl,
          }),
        }
      : {
          ...key,
          url: command.url,
          ...(command.repositoryWebUrl !== undefined && {
            repositoryWebUrl: command.repositoryWebUrl,
          }),
          source: command.source,
          linkedAt: DateTime.formatIso(now),
          snapshot: null,
          stack: null,
        };
    const branch = thread.branchPullRequest;
    const branchKey = branch ? legacyThreadPullRequestKey(branch) : null;
    // A link hides the branch pull request, so the first one keeps it: always when the
    // user links, and for one opened here when it is in another repository, such as a
    // tracked one.
    const keepsBranchPullRequest =
      command.source === "manual" ||
      (command.source === "created" &&
        branchKey !== null &&
        (branchKey.host !== key.host || branchKey.repository !== key.repository));
    pullRequests = [
      ...(keepsBranchPullRequest &&
      branch &&
      branchKey &&
      visibleThreadPullRequests(links).length === 0 &&
      !threadPullRequestKeysEqual(branchKey, key) &&
      !links.some((entry) => threadPullRequestKeysEqual(entry, branchKey))
        ? [
            {
              ...branchKey,
              url: branch.url,
              source: "manual" as const,
              linkedAt: DateTime.formatIso(now),
              snapshot: null,
              stack: null,
            },
          ]
        : []),
      ...links.filter((entry) => !threadPullRequestKeysEqual(entry, key)),
      link,
    ];
  } else if (command.type === "thread.pull-request.unlink") {
    if (!existing) return thread;
    const belongsToStack =
      existing.source === "stack" ||
      existing.stack !== null ||
      links.some(
        (link) =>
          link.host.toLowerCase() === key.host &&
          link.repository.toLowerCase() === key.repository &&
          link.stack?.layers.some((layer) => layer.number === key.number),
      );
    pullRequests = belongsToStack
      ? links.map((link) =>
          link === existing
            ? { ...withPullRequestWatch(link, undefined), source: "stack-dismissed" as const }
            : link,
        )
      : links.filter((link) => link !== existing);
  } else {
    if (!existing) return thread;
    pullRequests = links.map((link) =>
      link === existing ? { ...link, snapshot: command.snapshot, stack: command.stack } : link,
    );
  }
  return {
    ...thread,
    pullRequests,
    linkedPullRequest:
      thread.linkedPullRequest &&
      pullRequests.some(
        (link) =>
          link.source !== "stack-dismissed" &&
          threadPullRequestKeysEqual(link, legacyThreadPullRequestKey(thread.linkedPullRequest!)),
      )
        ? thread.linkedPullRequest
        : null,
    updatedAt: command.type === "thread.pull-request-link.sync" ? thread.updatedAt : now,
  };
}

function applyIssueLinkMutation(
  thread: OrchestrationV2AppThread,
  command: Extract<
    ThreadLinkMutationCommand,
    { readonly type: "thread.issue.link" | "thread.issue.unlink" }
  >,
  now: DateTime.Utc,
): OrchestrationV2AppThread {
  const links = thread.issues ?? [];
  const existing = links.find((link) => threadIssueKeysEqual(link, command));
  if (command.type === "thread.issue.unlink") {
    return existing
      ? { ...thread, issues: links.filter((link) => link !== existing), updatedAt: now }
      : thread;
  }
  if (existing) return thread;
  return {
    ...thread,
    issues: [
      ...links,
      {
        tracker: command.tracker,
        host: command.host.trim().toLowerCase(),
        scope: command.scope.trim(),
        key: command.key.trim(),
        projectId: command.projectId,
        url: command.url,
        displayKey: command.displayKey,
        title: command.title,
        source: command.source,
        linkedAt: DateTime.formatIso(now),
      },
    ],
    updatedAt: now,
  };
}

function buildInitialPullRequestWatch(
  existing: ThreadPullRequestLink,
  command: Extract<ThreadLinkMutationCommand, { readonly type: "thread.pull-request.watch" }>,
  startedAt: string,
): ThreadPullRequestWatch {
  return withUntil(
    existing.watch ?? {
      startedAt,
      headSha: null,
      failedChecks: [],
      passed: false,
      passedChecks: [],
      conflicting: false,
      // Watching again must not repeat check or conflict news the last watch told.
      ...(existing.endedWatch && {
        headSha: existing.endedWatch.headSha,
        failedChecks: existing.endedWatch.failedChecks,
        passed: existing.endedWatch.passed,
        passedChecks: existing.endedWatch.passedChecks,
        conflicting: existing.endedWatch.conflicting,
        rebaseRequired: existing.endedWatch.rebaseRequired,
      }),
      awaitingBaseline: existing.endedWatch ? existing.endedWatch.awaitingBaseline : "all",
      ...(existing.endedWatch?.owedChecks !== undefined && {
        owedChecks: existing.endedWatch.owedChecks,
      }),
      ...(existing.endedWatch?.awaitingApproval !== undefined && {
        awaitingApproval: existing.endedWatch.awaitingApproval,
      }),
      ...(existing.endedWatch?.approvalAnnounced !== undefined && {
        approvalAnnounced: existing.endedWatch.approvalAnnounced,
      }),
      // CI pending with no failure yet at the start may fail before the first read. A caller's
      // fresh read beats the link's last sync; a finished-checks answer kept from the last watch
      // may be an older head's.
      ...((command.checksPending !== undefined
        ? command.checksPending
        : existing.snapshot?.checksState === "pending" ||
          existing.endedWatch?.checksPending === true) && { checksPending: true }),
      ...(existing.endedWatch?.checksAwaitedSince !== undefined && {
        checksAwaitedSince: existing.endedWatch.checksAwaitedSince,
      }),
      remarksThrough: startedAt,
      remarkIds: [],
      wakes: 0,
    },
    command.until,
  );
}

function applyPullRequestWatchMutation(
  thread: OrchestrationV2AppThread,
  command: Extract<
    ThreadLinkMutationCommand,
    {
      readonly type:
        | "thread.pull-request.watch"
        | "thread.pull-request-watch.sync"
        | "thread.pull-request-watch.checks-reopen";
    }
  >,
  now: DateTime.Utc,
): OrchestrationV2AppThread {
  if (command.type === "thread.pull-request-watch.checks-reopen") {
    const linked = threadPullRequestsOf(thread);
    if (!linked.some((link) => link.watch?.checksPending !== undefined)) return thread;
    return {
      ...thread,
      pullRequests: linked.map((link) =>
        link.watch?.checksPending === undefined
          ? link
          : { ...link, watch: withoutChecksAnswer(link.watch) },
      ),
    };
  }
  const key = normalizeThreadPullRequestKey(command);
  const startedAt = DateTime.formatIso(now);
  const linked = threadPullRequestsOf(thread);
  const visible = (link: ThreadPullRequestLink) =>
    link.source !== "stack-dismissed" && threadPullRequestKeysEqual(link, key);
  const dismissed = linked.find((link) => threadPullRequestKeysEqual(link, key));
  const links =
    command.type === "thread.pull-request.watch" &&
    command.watching &&
    command.link !== undefined &&
    !linked.some(visible)
      ? [
          ...linked.filter((link) => !threadPullRequestKeysEqual(link, key)),
          {
            ...key,
            url: command.link.url,
            ...((command.link.repositoryWebUrl ?? dismissed?.repositoryWebUrl) !== undefined && {
              repositoryWebUrl: command.link.repositoryWebUrl ?? dismissed?.repositoryWebUrl,
            }),
            source: command.link.source,
            linkedAt: startedAt,
            snapshot: null,
            stack: null,
            ...(dismissed?.endedWatch && { endedWatch: dismissed.endedWatch }),
          },
        ]
      : linked;
  const existing = links.find(visible);
  if (existing === undefined) return thread;
  const watch =
    command.type === "thread.pull-request-watch.sync"
      ? existing.watch?.startedAt === command.startedAt
        ? syncedPullRequestWatch(existing.watch, command)
        : existing.watch
      : !command.watching
        ? undefined
        : buildInitialPullRequestWatch(existing, command, startedAt);
  if (watch === existing.watch && links === linked) return thread;
  const final =
    command.type === "thread.pull-request-watch.sync" && watch === undefined
      ? command.endedWatch
      : undefined;
  return {
    ...thread,
    pullRequests: links.map((link) =>
      link === existing
        ? withPullRequestWatch(final ? { ...link, watch: final } : link, watch)
        : link,
    ),
    updatedAt: command.type === "thread.pull-request.watch" ? now : thread.updatedAt,
  };
}

function applyThreadLinkMutation(
  thread: OrchestrationV2AppThread,
  command: ThreadLinkMutationCommand,
  now: DateTime.Utc,
): OrchestrationV2AppThread {
  switch (command.type) {
    case "thread.pull-request.link":
    case "thread.pull-request.unlink":
    case "thread.pull-request-link.sync":
      return applyPullRequestLinkMutation(thread, command, now);
    case "thread.issue.link":
    case "thread.issue.unlink":
      return applyIssueLinkMutation(thread, command, now);
    case "thread.pull-request.watch":
    case "thread.pull-request-watch.sync":
    case "thread.pull-request-watch.checks-reopen":
      return applyPullRequestWatchMutation(thread, command, now);
    case "thread.pull-request.sync":
      return {
        ...thread,
        branchPullRequest: command.branchPullRequest,
        ...(command.linkedPullRequest === undefined
          ? {}
          : withLegacyLinkedPullRequest(thread, command.linkedPullRequest, now)),
        updatedAt: thread.updatedAt,
      };
  }
}

export interface ThreadLinkCommandDeps {
  readonly projectionStore: ProjectionStoreV2["Service"];
  readonly projects: ProjectStoreV2["Service"];
  readonly eventSink: Pick<EventSinkV2Shape, "latestSequence">;
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
}

export function makeThreadLinkCommands(deps: ThreadLinkCommandDeps) {
  const { projectionStore, projects, eventSink, idAllocator } = deps;

  const validateWatch = Effect.fnUntraced(function* (
    command: Extract<ThreadLinkMutationCommand, { readonly type: "thread.pull-request.watch" }>,
    thread: OrchestrationV2AppThread,
  ) {
    if (!command.watching) return;
    if (isProviderNativeSubagentThread(thread)) {
      return yield* new OrchestratorSubagentThreadReadOnlyError({
        commandId: command.commandId,
        threadId: command.threadId,
      });
    }
    if (
      thread.settledOverride === "settled" ||
      thread.settledAt !== null ||
      thread.archivedAt !== null
    ) {
      return yield* rejectDispatch(
        command,
        `Thread ${command.threadId} is settled or archived and cannot watch pull requests.`,
      );
    }
    // Child tasks report to their parent, which owns PR monitoring; child watches would cause unrelated wakes.
    if (thread.lineage.relationshipToParent === "subagent") {
      return yield* rejectDispatch(
        command,
        `Thread ${command.threadId} is a subagent; its parent thread watches pull requests.`,
      );
    }
    // Agent watches use the latest executed run to catch calls racing Stop; users can still watch.
    if (command.link?.source === "agent") {
      const { runs } = yield* projectionStore
        .getThreadRecords(command.threadId, ["runs"])
        .pipe(mapDispatchError(command));
      const latest = latestExecutedRun(runs);
      if (
        latest !== null &&
        (yield* projectionStore
          .hasRunInterruptRequest(command.threadId, latest.id)
          .pipe(mapDispatchError(command)))
      ) {
        return yield* rejectDispatch(command, `Thread ${command.threadId} was stopped.`);
      }
    }
  });

  const validateSync = Effect.fnUntraced(function* (
    command: Extract<ThreadLinkMutationCommand, { readonly type: "thread.pull-request.sync" }>,
    thread: OrchestrationV2AppThread,
  ) {
    if (thread.archivedAt !== null) {
      return yield* rejectDispatch(command, `Thread ${command.threadId} is archived.`);
    }
    const project = yield* projects.get(command.projectId).pipe(mapDispatchError(command));
    const currentSequence = yield* eventSink
      .latestSequence({ threadId: command.threadId })
      .pipe(mapProjectionError(command.threadId));
    if (
      Option.isNone(project) ||
      project.value.deletedAt !== null ||
      project.value.workspaceRoot !== command.expected.workspaceRoot ||
      // A replacement rewrites pullRequests, which the expected fields do not capture.
      (command.linkedPullRequest !== undefined && currentSequence > command.snapshotSequence) ||
      thread.projectId !== command.projectId ||
      thread.branch !== command.expected.branch ||
      thread.worktreePath !== command.expected.worktreePath ||
      !threadPullRequestLinksEqual(
        thread.linkedPullRequest ?? null,
        command.expected.linkedPullRequest,
      ) ||
      !threadPullRequestLinksEqual(
        thread.branchPullRequest ?? null,
        command.expected.branchPullRequest,
      )
    ) {
      return yield* rejectDispatch(
        command,
        `Thread ${command.threadId} changed before pull request discovery.`,
      );
    }
  });

  const dispatchThreadLinkMutation = Effect.fnUntraced(function* (
    command: ThreadLinkMutationCommand,
    thread: OrchestrationV2AppThread,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    if (thread.deletedAt !== null) {
      return yield* rejectDispatch(command, `Thread ${command.threadId} is deleted.`);
    }
    if (command.type === "thread.pull-request.watch") {
      yield* validateWatch(command, thread);
    } else if (command.type === "thread.pull-request.sync") {
      yield* validateSync(command, thread);
    }

    const now = yield* DateTime.now;
    const updatedThread = applyThreadLinkMutation(thread, command, now);
    const emitEvent = emitCommandEvent(idAllocator, events, command);

    if (command.type === "thread.pull-request-watch.checks-reopen") {
      if (updatedThread === thread) return;
      yield* emitEvent({
        type: "thread.pull-request-synced",
        threadId: command.threadId,
        providerInstanceId: updatedThread.providerInstanceId,
        occurredAt: now,
        payload: updatedThread,
      });
      return;
    }

    if (
      command.type === "thread.pull-request-link.sync" ||
      command.type === "thread.pull-request-watch.sync"
    ) {
      if (updatedThread === thread) return;
      const link = threadPullRequestsOf(updatedThread).find((candidate) =>
        threadPullRequestKeysEqual(candidate, normalizeThreadPullRequestKey(command)),
      );
      if (link === undefined) return;
      yield* emitEvent({
        type: "thread.pull-request-link-updated",
        threadId: command.threadId,
        providerInstanceId: updatedThread.providerInstanceId,
        occurredAt: now,
        payload: link,
      });
      return;
    }

    yield* emitEvent({
      type:
        command.type === "thread.issue.link" || command.type === "thread.issue.unlink"
          ? ("thread.issue-synced" as const)
          : ("thread.pull-request-synced" as const),
      threadId: command.threadId,
      providerInstanceId: updatedThread.providerInstanceId,
      occurredAt: now,
      payload: updatedThread,
    });
  });

  return { dispatchThreadLinkMutation };
}

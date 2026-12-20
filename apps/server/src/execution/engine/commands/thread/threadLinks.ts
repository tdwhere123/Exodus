import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  OrchestrationV2ServerCommand,
} from "@exodus/contracts/execution";
import { threadIssueKeysEqual } from "@exodus/contracts/workspace";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Context from "effect/Context";

import {
  legacyThreadPullRequestKey,
  normalizeThreadPullRequestKey,
  threadPullRequestKeysEqual,
  threadPullRequestsOf,
  visibleThreadPullRequests,
} from "../../../../workspace/source-control/forge/threadPullRequests.ts";
import type { EventSinkV2Shape } from "../../commit/EventSink.ts";
import type { ProjectStoreV2 } from "../../../../workspace/project/store/ProjectStore.ts";
import { makeCommandEvent } from "../router/context.ts";
import type {
  CommandDispatchPlan,
  OrchestratorV2DispatchResult,
} from "../../../kernel/commandPlan.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import type { ThreadCommandExecutor } from "../../../kernel/ThreadCommandExecutor.ts";
import {
  mapDispatchError,
  mapProjectionError,
  OrchestratorDispatchError,
  type OrchestratorV2Error,
} from "../../../kernel/commandErrors.ts";
import { threadPullRequestLinksEqual, withLegacyLinkedPullRequest } from "./pullRequestLinks.ts";

const linkKinds = [
  "thread.pull-request.link",
  "thread.pull-request.unlink",
  "thread.pull-request-link.sync",
  "thread.issue.link",
  "thread.issue.unlink",
  "thread.pull-request.sync",
] as const satisfies ReadonlyArray<OrchestrationV2ServerCommand["type"]>;
const linkKindSet: ReadonlySet<string> = new Set(linkKinds);

export type ThreadLinkMutationCommand = Extract<
  OrchestrationV2ServerCommand,
  { readonly type: (typeof linkKinds)[number] }
>;

export function isThreadLinkMutation(
  command: OrchestrationV2ServerCommand,
): command is ThreadLinkMutationCommand {
  return linkKindSet.has(command.type);
}

export class ThreadLinkWrites extends Context.Service<
  ThreadLinkWrites,
  (
    command: ThreadLinkMutationCommand,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>
>()("@exodus/server/execution/engine/commands/thread/threadLinks/ThreadLinkWrites") {}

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
      ? links.map((link) => {
          if (link !== existing) return link;
          const { watch: _watch, ...rest } = link;
          return { ...rest, source: "stack-dismissed" as const };
        })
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

interface ThreadLinkWriteDeps {
  readonly projectionStore: Pick<ProjectionStoreV2["Service"], "getThread">;
  readonly threadDispatch: Pick<ThreadCommandExecutor["Service"], "withLock">;
  readonly commit: (
    command: ThreadLinkMutationCommand,
    plan: Effect.Effect<CommandDispatchPlan, OrchestratorV2Error>,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>;
  readonly projects: ProjectStoreV2["Service"];
  readonly eventSink: Pick<EventSinkV2Shape, "latestSequence">;
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
}

export function makeThreadLinkWrites(deps: ThreadLinkWriteDeps) {
  const { projects, eventSink, idAllocator } = deps;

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

  const plan = Effect.fn("ThreadLinkWrites.plan")(function* (
    command: ThreadLinkMutationCommand,
  ): Effect.fn.Return<CommandDispatchPlan, OrchestratorV2Error> {
    const thread = yield* deps.projectionStore
      .getThread(command.threadId)
      .pipe(mapProjectionError(command.threadId));
    if (thread.deletedAt !== null) {
      return yield* rejectDispatch(command, `Thread ${command.threadId} is deleted.`);
    }
    if (command.type === "thread.pull-request.sync") {
      yield* validateSync(command, thread);
    }

    const now = yield* DateTime.now;
    const updatedThread = applyThreadLinkMutation(thread, command, now);
    const oneEvent = <Event extends OrchestrationV2DomainEvent>(event: Omit<Event, "id">) =>
      makeCommandEvent<Event>(idAllocator, command, event).pipe(
        Effect.map((created) => ({ events: [created], effects: [] })),
      );

    if (command.type === "thread.pull-request-link.sync") {
      if (updatedThread === thread) return { events: [], effects: [] };
      const link = threadPullRequestsOf(updatedThread).find((candidate) =>
        threadPullRequestKeysEqual(candidate, normalizeThreadPullRequestKey(command)),
      );
      if (link === undefined) return { events: [], effects: [] };
      return yield* oneEvent({
        type: "thread.pull-request-link-updated",
        threadId: command.threadId,
        providerInstanceId: updatedThread.providerInstanceId,
        occurredAt: now,
        payload: link,
      });
    }

    return yield* oneEvent({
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

  // The shared receipt gate checks retries before evaluating the projection read.
  return ThreadLinkWrites.of((command) =>
    deps.threadDispatch.withLock(command.threadId, deps.commit(command, plan(command))),
  );
}

import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  OrchestrationV2ServerCommand,
  OrchestrationV2ThreadShell,
} from "@exodus/contracts/execution";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

import type { CheckpointThreadContext } from "../git/checkpoint/CheckpointContextPort.ts";

const linkKinds = [
  "thread.pull-request.link",
  "thread.pull-request.unlink",
  "thread.pull-request-link.sync",
  "thread.issue.link",
  "thread.issue.unlink",
  "thread.pull-request.sync",
] as const satisfies ReadonlyArray<OrchestrationV2ServerCommand["type"]>;

export type SourceControlThreadLinkCommand = Extract<
  OrchestrationV2ServerCommand,
  { readonly type: (typeof linkKinds)[number] }
>;

export type SourceControlThreadError = Error & { readonly _tag: string };

export type PullRequestThreadSnapshot = Pick<
  OrchestrationV2AppThread,
  | "id"
  | "projectId"
  | "lineage"
  | "createdAt"
  | "updatedAt"
  | "branch"
  | "worktreePath"
  | "archivedAt"
  | "settledOverride"
  | "settledAt"
  | "linkedPullRequest"
  | "branchPullRequest"
  | "pullRequests"
>;

export type PullRequestThreadRecord = Pick<
  OrchestrationV2AppThread,
  "id" | "projectId" | "lineage" | "settledOverride" | "settledAt" | "pullRequests"
>;

export class SourceControlThreadPort extends Context.Service<
  SourceControlThreadPort,
  {
    readonly writeThreadLink: (
      command: SourceControlThreadLinkCommand,
    ) => Effect.Effect<unknown, SourceControlThreadError>;
    readonly getThreadShell: (
      threadId: ThreadId,
      options?: { readonly includeInheritedItems?: boolean },
    ) => Effect.Effect<OrchestrationV2ThreadShell | null, SourceControlThreadError>;
    readonly getCheckpointContext: (
      threadId: ThreadId,
    ) => Effect.Effect<CheckpointThreadContext, SourceControlThreadError>;
    readonly getPullRequestSnapshot: (options: {
      readonly threadId?: ThreadId;
      readonly unsettledOnly?: boolean;
    }) => Effect.Effect<
      {
        readonly snapshotSequence: number;
        readonly threads: ReadonlyArray<PullRequestThreadSnapshot>;
      },
      SourceControlThreadError
    >;
    readonly getThreadsWithPullRequests: (
      threadId?: ThreadId,
      options?: { readonly includeArchived?: boolean },
    ) => Effect.Effect<ReadonlyArray<PullRequestThreadRecord>, SourceControlThreadError>;
  }
>()("@exodus/server/workspace/source-control/thread/SourceControlThreadPort") {}

export class SourceControlDomainEventPort extends Context.Service<
  SourceControlDomainEventPort,
  {
    readonly liveDomainEvents: Stream.Stream<OrchestrationV2DomainEvent>;
    readonly awaitReady: Effect.Effect<void>;
  }
>()(
  "@exodus/server/workspace/source-control/thread/SourceControlThreadPort/SourceControlDomainEventPort",
) {}

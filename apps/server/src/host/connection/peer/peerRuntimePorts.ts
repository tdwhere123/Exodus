import type { NodeId, ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2Run,
  OrchestrationV2ServerCommand,
  OrchestrationV2StoredEvent,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type { OrchestratorMcpFailure } from "@exodus/contracts/protocol/mcp";
import * as Context from "effect/Context";
import type * as DateTime from "effect/DateTime";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";

import type {
  McpCallerLimits,
  McpInvocationScope,
} from "../../../protocol/command/McpInvocationContext.ts";

export class PeerLinkThreadPortError extends Schema.TaggedError<PeerLinkThreadPortError>()(
  "PeerLinkThreadPortError",
  {
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return this.cause instanceof Error && this.cause.message.length > 0
      ? this.cause.message
      : "Peer link thread runtime request failed.";
  }
}

export class RemoteDelegationPortError extends Schema.TaggedError<RemoteDelegationPortError>()(
  "RemoteDelegationPortError",
  {
    reason: Schema.Literals(["thread_not_found", "operation_failed"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return this.reason === "thread_not_found"
      ? "The target thread was not found."
      : "Remote delegation thread runtime request failed.";
  }
}

export class PeerForwardingCallerPort extends Context.Service<
  PeerForwardingCallerPort,
  {
    readonly resolveForwardingCaller: (scope: McpInvocationScope) => Effect.Effect<
      {
        readonly caller: { readonly id: ThreadId; readonly title: string } | undefined;
        readonly limits: McpCallerLimits;
      },
      OrchestratorMcpFailure
    >;
  }
>()("@exodus/server/host/connection/peer/peerRuntimePorts/PeerForwardingCallerPort") {}

export type LinkRequestTurnItem = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "link_request" }
>;

export class PeerLinkThreadPort extends Context.Service<
  PeerLinkThreadPort,
  {
    readonly readLinkRequestCards: (threadId: ThreadId) => Effect.Effect<
      {
        readonly deletedAt: DateTime.Utc | null;
        readonly items: ReadonlyArray<LinkRequestTurnItem>;
      },
      PeerLinkThreadPortError
    >;
    readonly getThreadRuns: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<OrchestrationV2Run>, PeerLinkThreadPortError>;
    readonly recordLinkRequest: (
      command: Extract<OrchestrationV2ServerCommand, { readonly type: "link_request.record" }>,
    ) => Effect.Effect<void, PeerLinkThreadPortError>;
  }
>()("@exodus/server/host/connection/peer/peerRuntimePorts/PeerLinkThreadPort") {}

export class RemoteDelegationRuntimePort extends Context.Service<
  RemoteDelegationRuntimePort,
  {
    readonly getThreadAndRuns: (threadId: ThreadId) => Effect.Effect<
      {
        readonly thread: OrchestrationV2ThreadProjection["thread"];
        readonly runs: ReadonlyArray<OrchestrationV2Run>;
      },
      RemoteDelegationPortError
    >;
    readonly getTask: (
      parentThreadId: ThreadId,
      taskId: NodeId,
    ) => Effect.Effect<
      {
        readonly thread: OrchestrationV2ThreadProjection["thread"];
        readonly task: OrchestrationV2Subagent | undefined;
      },
      RemoteDelegationPortError
    >;
    readonly listTasks: (
      parentThreadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<OrchestrationV2Subagent>, RemoteDelegationPortError>;
    readonly recordRemoteTask: (
      request: Omit<
        Extract<OrchestrationV2ServerCommand, { readonly type: "delegated_task.remote.request" }>,
        "type"
      >,
    ) => Effect.Effect<
      { readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent> },
      RemoteDelegationPortError
    >;
    readonly settleRemoteTask: (
      result: Omit<
        Extract<OrchestrationV2ServerCommand, { readonly type: "delegated_task.remote.complete" }>,
        "type"
      >,
    ) => Effect.Effect<void, RemoteDelegationPortError>;
    readonly getThreadEventSequence: (
      threadId: ThreadId,
    ) => Effect.Effect<number, RemoteDelegationPortError>;
    readonly streamSubagentUpdatesFrom: (
      threadId: ThreadId,
      afterSequence: number,
    ) => Stream.Stream<OrchestrationV2StoredEvent, RemoteDelegationPortError>;
    readonly streamRemoteStopsOwed: Stream.Stream<
      { readonly parentThreadId: ThreadId; readonly taskId: NodeId },
      RemoteDelegationPortError
    >;
    readonly getOpenRemoteDelegatedTasks: Effect.Effect<
      ReadonlyArray<{ readonly parentThreadId: ThreadId; readonly taskId: NodeId }>,
      RemoteDelegationPortError
    >;
    readonly getProjectWorkspaceRoot: (projectId: ProjectId) => Effect.Effect<string | undefined>;
    readonly resolveRepositoryCanonicalKey: (
      workspaceRoot: string,
    ) => Effect.Effect<string | undefined>;
  }
>()("@exodus/server/host/connection/peer/peerRuntimePorts/RemoteDelegationRuntimePort") {}

import type {
  OrchestrationV2ServerCommand,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
} from "@exodus/contracts/execution";
import type { CommandId, ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import type * as DateTime from "effect/DateTime";
import type * as Effect from "effect/Effect";
import type { UnsequencedProjectEvent } from "../../../platform/sqlite/OrchestrationEventStore.ts";

export interface WorkspaceThreadSnapshot {
  readonly schemaVersion: number;
  readonly snapshotSequence: number;
  readonly threads: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly archivedThreads: ReadonlyArray<OrchestrationV2ThreadShell>;
}

type ThreadFilter = { readonly projectId?: ProjectId; readonly worktreePath?: string };
type ThreadReadError = Error & { readonly _tag: string };

export class WorkspaceThreadRecords extends Context.Service<
  WorkspaceThreadRecords,
  {
    readonly getThreadShell: (
      threadId: ThreadId,
    ) => Effect.Effect<OrchestrationV2ThreadShell | null, ThreadReadError>;
    readonly getThreadProjection: (
      threadId: ThreadId,
    ) => Effect.Effect<Pick<OrchestrationV2ThreadProjection, "visibleTurnItems">, ThreadReadError>;
    readonly getShellSnapshot: (
      filter: ThreadFilter,
    ) => Effect.Effect<WorkspaceThreadSnapshot, ThreadReadError>;
    readonly readShellSnapshot: (
      filter: ThreadFilter,
    ) => Effect.Effect<Effect.Effect<WorkspaceThreadSnapshot, ThreadReadError>, ThreadReadError>;
  }
>()("@exodus/server/workspace/project/store/workspaceThreadPorts/WorkspaceThreadRecords") {}

export class WorkspaceThreadCommands extends Context.Service<
  WorkspaceThreadCommands,
  {
    readonly getThreadShell: WorkspaceThreadRecords["Service"]["getThreadShell"];
    readonly getShellSnapshot: WorkspaceThreadRecords["Service"]["getShellSnapshot"];
    readonly linkCreatedPullRequest: (
      command: Extract<OrchestrationV2ServerCommand, { type: "thread.pull-request.link" }>,
    ) => Effect.Effect<void, Error>;
  }
>()("@exodus/server/workspace/project/store/workspaceThreadPorts/WorkspaceThreadCommands") {}

interface ProjectCommandIdentity {
  readonly commandId: CommandId;
  readonly projectId: ProjectId;
  readonly commandType: string;
}

interface ProjectReceipt {
  readonly projectId: ProjectId;
  readonly commandType: string;
  readonly status: "accepted" | "rejected";
  readonly error: string | null;
}

export class ProjectCommandPersistence extends Context.Service<
  ProjectCommandPersistence,
  {
    readonly commitProjectCommand: (
      input: ProjectCommandIdentity & {
        readonly acceptedAt: DateTime.Utc;
        readonly event: UnsequencedProjectEvent;
      },
    ) => Effect.Effect<{ readonly receipt: ProjectReceipt }, Error>;
    readonly commitRejectedProjectCommand: (
      input: ProjectCommandIdentity & {
        readonly rejectedAt: DateTime.Utc;
        readonly error: string;
      },
    ) => Effect.Effect<ProjectReceipt, Error>;
    readonly deleteChildThread: (input: {
      readonly projectId: ProjectId;
      readonly commandId: CommandId;
      readonly threadId: ThreadId;
    }) => Effect.Effect<void, Error | string>;
    readonly clearProjectSettingsOverrides: (projectId: ProjectId) => Effect.Effect<void>;
  }
>()("@exodus/server/workspace/project/store/workspaceThreadPorts/ProjectCommandPersistence") {}

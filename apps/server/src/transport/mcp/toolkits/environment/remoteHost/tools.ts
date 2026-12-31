import { ExecutionHostProfile } from "@exodus/contracts/host/execution-hosts";
import { ProjectId } from "@exodus/contracts/protocol/identity";
import { OrchestratorMcpFailure } from "@exodus/contracts/protocol/mcp";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as Schema from "effect/Schema";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as SourceAuthorization from "../../../../../access/disclosure/SourceAuthorization.ts";
import {
  ExodusToolCategoryTag,
  HostsListToolName,
  RemoteWorkspaceInspectToolName,
  RemoteWorkspaceReadToolName,
  RemoteWorkerAcceptToolName,
  RemoteWorkerStatusToolName,
  RemoteWorkerAnswerToolName,
  RemoteWorkerStopToolName,
} from "../../../../../access/tool-policy/toolCatalog.ts";
import { ThreadManagementService } from "../../../../../execution/threads/ThreadManagementService.ts";
import { ServerEnvironment } from "../../../../../host/connection/endpoints/ServerEnvironment.ts";
import { ServerConfig } from "../../../../../platform/config/ServerConfig.ts";
import * as McpInvocationContext from "../../../../../protocol/command/McpInvocationContext.ts";
import {
  RemoteLeaseView,
  RemoteWorkerAcceptInput,
  RemoteWorkerAnswerInput,
  RemoteWorkerAnswerResult,
} from "../../../../../work/remote/remoteLease.ts";

const failure = OrchestratorMcpFailure;
const WorkspaceKind = Schema.Literals(["file", "diff", "git_status", "preview"]);
const ReceiptKey = Schema.Struct({
  receiptKey: Schema.String,
});

const personaDependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService,
  SourceAuthorization.SourceAuthorization,
  SqlClient.SqlClient,
] as const;

const leaseReadDependencies = [
  McpInvocationContext.McpInvocationContext,
  SqlClient.SqlClient,
] as const;

const leaseWriteDependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService,
  SqlClient.SqlClient,
] as const;

const HostsListTool = Tool.make(HostsListToolName, {
  description:
    "List allowed hosts and pressure. Current Main localReadRoots supports read/ls/grep/find; personalReadRoots supports only read/ls. Both recheck authorization.",
  // An empty struct serializes as anyOf [object, array] and is rejected as a tool schema.
  parameters: Schema.Struct({
    environmentId: Schema.optional(
      Schema.String.annotate({
        description: "Limit the list to one environment. Defaults to every host this Bot may use.",
      }),
    ),
  }),
  success: Schema.Struct({
    hosts: Schema.Array(ExecutionHostProfile),
    personalReadRoots: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          title: Schema.String,
          path: Schema.String,
          access: Schema.Literal("read"),
        }),
      ),
    ),
    localReadRoots: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          projectId: ProjectId,
          title: Schema.String,
          path: Schema.String,
          access: Schema.Literals(["read", "work"]),
        }),
      ),
    ),
  }),
  failure,
  failureMode: "return" as const,
  dependencies: [
    ...personaDependencies,
    ServerEnvironment,
    FileSystem.FileSystem,
    Path.Path,
    ServerConfig,
  ],
})
  .annotate(Tool.Title, HostsListToolName)
  .annotate(Tool.Readonly, true)
  .annotate(ExodusToolCategoryTag, "conversation_history")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const RemoteWorkspaceReadTool = Tool.make(RemoteWorkspaceReadToolName, {
  description:
    "Read file, diff, git status or preview port on an authorized remote host. For local files see exodus_hosts_list: localReadRoots (native read/ls/grep/find), personalReadRoots (read/ls only). For a frozen Worker diff pass its attemptId as path and exact projectId.",
  parameters: Schema.Struct({
    environmentId: Schema.String.annotate({
      description: "A registered authorized remote host ID from exodus_hosts_list, never local.",
    }),
    projectId: Schema.NullOr(ProjectId),
    kind: WorkspaceKind,
    path: Schema.NullOr(Schema.String),
    port: Schema.NullOr(Schema.Int),
  }),
  success: Schema.Struct({ text: Schema.String }),
  failure,
  failureMode: "return" as const,
  dependencies: [...personaDependencies],
})
  .annotate(Tool.Title, RemoteWorkspaceReadToolName)
  .annotate(Tool.Readonly, true)
  .annotate(ExodusToolCategoryTag, "conversation_history")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const RemoteWorkerAcceptTool = Tool.make(RemoteWorkerAcceptToolName, {
  description: "Accept one remote worker lease. The same receipt key returns the same lease.",
  parameters: RemoteWorkerAcceptInput,
  success: RemoteLeaseView,
  failure,
  failureMode: "return" as const,
  dependencies: [...leaseWriteDependencies],
})
  .annotate(Tool.Title, RemoteWorkerAcceptToolName)
  .annotate(Tool.Readonly, false)
  .annotate(ExodusToolCategoryTag, "conversation_core")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromThreads);

const RemoteWorkerStatusTool = Tool.make(RemoteWorkerStatusToolName, {
  description:
    "Read one remote worker lease. A missing receipt is unknown and does not create one.",
  parameters: ReceiptKey,
  success: RemoteLeaseView,
  failure,
  failureMode: "return" as const,
  dependencies: [...leaseReadDependencies],
})
  .annotate(Tool.Title, RemoteWorkerStatusToolName)
  .annotate(Tool.Readonly, true)
  .annotate(ExodusToolCategoryTag, "conversation_core")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromThreads);

const RemoteWorkerStopTool = Tool.make(RemoteWorkerStopToolName, {
  description: "Stop one remote worker lease.",
  parameters: ReceiptKey,
  success: RemoteLeaseView,
  failure,
  failureMode: "return" as const,
  dependencies: [...leaseWriteDependencies],
})
  .annotate(Tool.Title, RemoteWorkerStopToolName)
  .annotate(Tool.Readonly, false)
  .annotate(ExodusToolCategoryTag, "conversation_core")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromThreads);

const RemoteWorkerAnswerTool = Tool.make(RemoteWorkerAnswerToolName, {
  description: "Route an answer for one pending remote worker interaction back to its live run.",
  parameters: RemoteWorkerAnswerInput,
  success: RemoteWorkerAnswerResult,
  failure,
  failureMode: "return" as const,
  dependencies: [...leaseWriteDependencies],
})
  .annotate(Tool.Title, RemoteWorkerAnswerToolName)
  .annotate(Tool.Readonly, false)
  .annotate(ExodusToolCategoryTag, "conversation_core")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromThreads);

const RemoteWorkspaceInspectTool = Tool.make(RemoteWorkspaceInspectToolName, {
  description: "Read a workspace path that belongs to a remote worker lease on this machine.",
  parameters: Schema.Struct({
    kind: WorkspaceKind,
    projectId: Schema.NullOr(Schema.String),
    path: Schema.NullOr(Schema.String),
    port: Schema.NullOr(Schema.Int),
  }),
  success: Schema.Struct({ text: Schema.String }),
  failure,
  failureMode: "return" as const,
  dependencies: [...leaseReadDependencies],
})
  .annotate(Tool.Title, RemoteWorkspaceInspectToolName)
  .annotate(Tool.Readonly, true)
  .annotate(ExodusToolCategoryTag, "conversation_core")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromThreads);

export const RemoteHostToolkit = Toolkit.make(
  HostsListTool,
  RemoteWorkspaceReadTool,
  RemoteWorkerAcceptTool,
  RemoteWorkerStatusTool,
  RemoteWorkerStopTool,
  RemoteWorkerAnswerTool,
  RemoteWorkspaceInspectTool,
);

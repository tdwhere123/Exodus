import { ChatFileAttachment, ChatImageAttachment } from "@exodus/contracts/content";
import {
  ModelSelection,
  OrchestrationV2DelegatedFrom,
  OrchestrationV2RunStatus,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
  OrchestrationV2WorkflowOrigin,
  ProviderInteractionMode,
  RuntimeMode,
} from "@exodus/contracts/execution";
import {
  clampedPositiveInt,
  OrchestratorMcpClientRequestId,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@exodus/contracts/protocol/mcp";
import {
  NonNegativeInt,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@exodus/contracts/protocol/identity";
import { Project, ProjectCreatePayload } from "@exodus/contracts/workspace";
import { Tool } from "effect/ai";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

// Keep screenshot provenance in app metadata; its recursive tree breaks model tool schemas.
export const McpAttachmentInput = Schema.Union([
  ChatImageAttachment.mapFields(Struct.omit(["source"])),
  ChatFileAttachment,
]);

export const ProjectListToolName = "exodus_project_list" as const;
export const ProjectListDescription = "List projects. Pages can shift.";
export const ProjectListParameters = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  cursor: Schema.optional(NonNegativeInt),
  limit: Schema.optional(clampedPositiveInt(100)),
});
export const ProjectListSuccess = Schema.Struct({
  projects: Schema.Array(Project),
  nextCursor: Schema.NullOr(NonNegativeInt),
});

export const ProjectCreateToolName = "exodus_project_create" as const;
export const ProjectCreateDescription =
  "Register a project folder. `createWorkspaceRootIfMissing` creates it; a registered folder is rejected. No `workspaceRoot`: makes a git repo from `title` with README, icon, first commit (`commitError` on failure; project still exists). Clone first with `exodus_project_clone` if needed.";
export const ProjectCreateParameters = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  ...ProjectCreatePayload.fields,
  workspaceRoot: Schema.optional(ProjectCreatePayload.fields.workspaceRoot),
});
export const ProjectCreateSuccess = Schema.Struct({
  ...Project.fields,
  commitError: Schema.optional(Schema.String),
});

export const ThreadLaunchToolName = "exodus_thread_launch" as const;
export const ThreadLaunchDescription =
  "Create a top-level thread in its workspace before starting. Task in `message`. Omit `projectId`, model and modes to inherit yours (outside a thread, pass `projectId` or `scratch`); modes cannot exceed yours. On error or lost reply, reuse `clientRequestId`. Follow it with `exodus_thread_read` or `exodus_thread_wait`. Mention it with its `link`.";
export const ThreadLaunchParameters = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  projectId: Schema.optional(ProjectId),
  scratch: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "No project: a new Scratch folder. Not with `projectId` or `workspaceStrategy`.",
    }),
  ),
  title: TrimmedNonEmptyString,
  generateTitle: Schema.optional(Schema.Boolean),
  modelSelection: Schema.optional(ModelSelection),
  runtimeMode: Schema.optional(RuntimeMode),
  interactionMode: Schema.optional(ProviderInteractionMode),
  workspaceStrategy: Schema.optional(
    OrchestrationV2ThreadLaunchWorkspaceStrategy.annotate({
      description:
        "'worktree': new checkout from `baseRef`. Honor a requested base. Otherwise, independent work uses the default branch as `remote/branch` (e.g. `origin/main`) with `startFromOrigin: true`; with no remote, use the local default branch. Required unpublished commits and dependent or stacked work use their local base with `startFromOrigin: false`. 'existing_worktree': bind `worktreePath`, a project worktree. 'root': project checkout, the default, not your worktree. Uncommitted edits are not copied.",
    }),
  ),
  message: Schema.optional(
    Schema.String.check(Schema.isMaxLength(120000)).annotate({
      description: "First prompt. Omit it and `attachments` for idle.",
    }),
  ),
  attachments: Schema.optional(Schema.Array(McpAttachmentInput).check(Schema.isMaxLength(8))),
  outputSchema: Schema.optional(
    Schema.Record(Schema.String, Schema.Json).annotate({
      description: "As in `exodus_thread_send`. Needs `message`.",
    }),
  ),
  clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
  /** Set by a linked environment launching its agent's delegated task here; ignored otherwise. */
  delegatedFrom: Schema.optional(OrchestrationV2DelegatedFrom),
  /** Set by a linked environment whose workflow run this thread is a step of; ignored otherwise. */
  workflowRun: Schema.optional(OrchestrationV2WorkflowOrigin),
});
export const ThreadLaunchSuccess = Schema.Struct({
  threadId: ThreadId,
  link: Schema.optional(Schema.String),
  projectId: ProjectId,
  modelSelection: ModelSelection,
  runId: Schema.NullOr(RunId),
  status: Schema.NullOr(OrchestrationV2RunStatus),
});

export const RemoteProjectListTool = Tool.make(ProjectListToolName, {
  description: ProjectListDescription,
  parameters: ProjectListParameters,
  success: ProjectListSuccess,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
});

export const RemoteProjectCreateTool = Tool.make(ProjectCreateToolName, {
  description: ProjectCreateDescription,
  parameters: ProjectCreateParameters,
  success: ProjectCreateSuccess,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
});

export const RemoteThreadLaunchTool = Tool.make(ThreadLaunchToolName, {
  description: ThreadLaunchDescription,
  parameters: ThreadLaunchParameters,
  success: ThreadLaunchSuccess,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
});

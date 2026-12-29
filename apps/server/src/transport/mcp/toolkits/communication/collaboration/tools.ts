import {
  ExternalMcpTask,
  OrchestratorMcpFailure,
  OrchestratorMcpRequestSecretInput,
  OrchestratorMcpRequestSecretResult,
} from "@exodus/contracts/protocol/mcp";
import {
  BotId,
  PositiveInt,
  EntityVersion,
  Revision,
  SourceId,
  RequestId,
} from "@exodus/contracts/protocol/identity";
import {
  BatchCreateBotsPayload,
  BotBatchCreateResultCard,
  BUILT_IN_BOT_PORTRAIT_IDS,
  CreateBotsToolName,
  BotModelListInput,
  BotModelListResult,
  ListBotModelsToolName,
  PersonaDocumentWriteResult,
  SELF_AGREEMENT_WRITE_TOOL_DESCRIPTION,
  SELF_HABITS_WRITE_TOOL_DESCRIPTION,
  UpdateSelfAgreementToolName,
  UpdateSelfHabitsToolName,
} from "@exodus/contracts/bot";
import {
  RICH_UI_COMPONENT_KINDS,
  RichPrimitiveStateValue,
  RichViewId,
  RichViewStatus,
} from "@exodus/contracts/content";
import {
  BotHistoryContextInput,
  BotHistoryContextResult,
  BotHistoryReadInput,
  BotHistoryReadResult,
  BotHistorySearchInput,
  BotHistorySearchResult,
  HistoryContextToolName,
  HistoryReadToolName,
  HistorySearchToolName,
} from "@exodus/contracts/conversation";
import { SourceRevisionRef } from "@exodus/contracts/source";
import {
  StartWorkerCommandResult,
  StartWorkerPayload,
  WorkTargetEnvironmentId,
  WorkWorkspaceStrategy,
  MatterSuggestion,
  MatterText,
} from "@exodus/contracts/work";
import { isExodusMcpToolAllowed } from "@exodus/provider-core/server/toolCeiling";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Context from "effect/Context";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { RequestProjectAccessResult } from "../../../../../conversation/segment/projectAccessRequest.ts";

import { RoomPublicReplyText } from "../../../../../conversation/room/admission/roomDiscussionReply.ts";
import {
  RoomInvitationResult,
  RoomInvitationToolResult,
  RoomInvitationQuestion,
} from "../../../../../conversation/room/admission/roomInvitation.ts";
import { RoomInvitationRoster } from "../../../../../conversation/room/admission/roomInvitationTurn.ts";
import * as ThreadManagementService from "../../../../../execution/threads/ThreadManagementService.ts";
import * as SourceAuthorization from "../../../../../access/disclosure/SourceAuthorization.ts";
import * as McpInvocationContext from "../../../../../protocol/command/McpInvocationContext.ts";
import * as McpToolAccess from "../../../access/McpToolAccess.ts";
import { OrchestrationEventStore } from "../../../../../platform/sqlite/OrchestrationEventStore.ts";
import { RICH_CONTENT_CHANNEL_SELECTION } from "../../content/html/tools.ts";
import { BotService } from "../../../../../bot/identity/BotService.ts";
import * as PersonaDocuments from "../../../../../bot/persona/storage/PersonaDocuments.ts";
import { ExodusUiToolName } from "../../../../../content/rich/richContentService.ts";
import {
  ExodusToolCategoryTag,
  OrganizeDocumentsToolName,
  MatterToolName,
  ExodusToolExposureHintsTag,
  RequestProjectAccessToolName,
  RoomInviteMemberToolName,
  RoomInviteRosterToolName,
  RoomReplyToInviterToolName,
  StartWorkerToolName,
} from "../../../../../access/tool-policy/toolCatalog.ts";
import { EventReadTool, EventSearchTool } from "./eventLookup.ts";

export { RequestProjectAccessToolName, StartWorkerToolName };

const enabledForExecution = (toolName: string, { allowWorker }: { allowWorker: boolean }) =>
  McpToolAccess.onlyFromCallingThreadWhen(() => {
    const fiber = Fiber.getCurrent();
    const scope =
      fiber && Context.getOrUndefined(fiber.context, McpInvocationContext.McpInvocationContext);
    return (
      scope?.thread?.execution !== undefined &&
      (allowWorker || scope.executionKind !== "ephemeral_worker") &&
      scope.executionToolIds !== undefined &&
      isExodusMcpToolAllowed(scope.executionToolIds, toolName)
    );
  });

const personaWriteDependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  PersonaDocuments.PersonaDocuments,
  SourceAuthorization.SourceAuthorization,
  SqlClient.SqlClient,
] as const;

const UpdateSelfAgreementTool = Tool.make(UpdateSelfAgreementToolName, {
  description: `Update this Bot's explicit long-term agreements with the user. ${SELF_AGREEMENT_WRITE_TOOL_DESCRIPTION} Requires expectedRevision for optimistic concurrency and the human message's source.sourceId as sourceRef.`,
  parameters: Schema.Struct({
    expectedRevision: Schema.NullOr(Revision),
    change: Schema.String,
    sourceRef: SourceId,
  }),
  success: PersonaDocumentWriteResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [...personaWriteDependencies],
})
  .annotate(Tool.Title, "Update self-agreement")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, true)
  .annotate(ExodusToolCategoryTag, "persona_self_write")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const UpdateSelfHabitsTool = Tool.make(UpdateSelfHabitsToolName, {
  description: `Update this Bot's autonomous self-identity and habits. ${SELF_HABITS_WRITE_TOOL_DESCRIPTION} Requires expectedRevision for optimistic concurrency.`,
  parameters: Schema.Struct({
    expectedRevision: Schema.NullOr(Revision),
    change: Schema.String,
  }),
  success: PersonaDocumentWriteResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [...personaWriteDependencies],
})
  .annotate(Tool.Title, "Update self-identity and habits")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, true)
  .annotate(ExodusToolCategoryTag, "persona_self_write")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const CreateBotsTool = Tool.make(CreateBotsToolName, {
  description: `Create persistent Bots only on explicit human request. Use source.sourceId as sourceRef; keep batch/item keys stable. Optional avatar: ${BUILT_IN_BOT_PORTRAIT_IDS.join(", ")}. Choose defaultModel via exodus_list_bot_models or omit for unready. Retry corrected failures with retryFailedOnly and unchanged source/keys.`,
  parameters: Schema.Struct({ ...BatchCreateBotsPayload.fields, sourceRef: SourceId }),
  success: BotBatchCreateResultCard,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    BotService,
  ],
})
  .annotate(Tool.Title, "Create Bots")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, true)
  .annotate(ExodusToolCategoryTag, "bot_management")
  .annotate(McpSchema.EnabledWhen, enabledForExecution(CreateBotsToolName, { allowWorker: false }));

const RoomInviteRosterTool = Tool.make(RoomInviteRosterToolName, {
  description:
    "List eligible member IDs for one invitation in this Coordinator Run; queues nobody.",
  parameters: Schema.Struct({
    limit: Schema.optionalKey(PositiveInt.check(Schema.isLessThanOrEqualTo(32))),
  }),
  success: RoomInvitationRoster,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    SourceAuthorization.SourceAuthorization,
    SqlClient.SqlClient,
  ],
})
  .annotate(Tool.Title, "Read eligible Room members")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, true)
  .annotate(ExodusToolCategoryTag, "conversation_core")
  .annotate(ExodusToolExposureHintsTag, { allowEphemeralWorker: false })
  .annotate(
    McpSchema.EnabledWhen,
    enabledForExecution(RoomInviteRosterToolName, { allowWorker: false }),
  );

const roomWriteDependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  SourceAuthorization.SourceAuthorization,
  SqlClient.SqlClient,
] as const;

const RoomInviteMemberTool = Tool.make(RoomInviteMemberToolName, {
  description:
    "As Room Coordinator, propose one eligible member from exodus_room_invite_recipients for the current human message. Supply a specific public question without private context or tool instructions. Suggested awaits the user's decision and sends nothing. Skipped is final. Accepted means queued, not running or replied. Only a Room grant covering this member and the dispatch allowance permits automatic admission. Set allowReply only if you must summarize one directed public reply; otherwise let the member answer directly.",
  parameters: Schema.Struct({
    recipientBotId: BotId,
    question: RoomInvitationQuestion,
    allowReply: Schema.optionalKey(Schema.Boolean),
  }),
  success: RoomInvitationToolResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [...roomWriteDependencies],
})
  .annotate(Tool.Title, "Invite a Room member")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Idempotent, true)
  .annotate(ExodusToolCategoryTag, "conversation_core")
  .annotate(ExodusToolExposureHintsTag, { allowEphemeralWorker: false })
  .annotate(
    McpSchema.EnabledWhen,
    enabledForExecution(RoomInviteMemberToolName, { allowWorker: false }),
  );

const RoomReplyToInviterTool = Tool.make(RoomReplyToInviterToolName, {
  description:
    "Reply once to your inviting Coordinator, explicitly addressed and visible to the whole Room. Exclude private context, credentials and private thread links. No further dispatch is authorized. Accepted means queued, not replied.",
  parameters: Schema.Struct({
    publicMessage: RoomPublicReplyText,
  }),
  success: RoomInvitationResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [...roomWriteDependencies],
})
  .annotate(Tool.Title, "Reply to the inviting Bot in this Room")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Idempotent, true)
  .annotate(ExodusToolCategoryTag, "conversation_core")
  .annotate(ExodusToolExposureHintsTag, { allowEphemeralWorker: false })
  .annotate(
    McpSchema.EnabledWhen,
    enabledForExecution(RoomReplyToInviterToolName, { allowWorker: false }),
  );

const ListBotModelsTool = Tool.make(ListBotModelsToolName, {
  description:
    "Find ready Pi models on this Host by model or instance ID. In exodus_create_bots copy instanceId and model exactly; use an allowedEfforts value or null (auto). Page with nextOffset and the same query.",
  parameters: BotModelListInput,
  success: BotModelListResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    BotService,
  ],
})
  .annotate(Tool.Title, "List Bot models")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, true)
  .annotate(ExodusToolCategoryTag, "bot_management")
  .annotate(
    McpSchema.EnabledWhen,
    enabledForExecution(ListBotModelsToolName, { allowWorker: false }),
  );

const StartWorkerTool = Tool.make(StartWorkerToolName, {
  description:
    "For one external MCP call, pass the granted serverId, version, tool and exact argumentsJson object in externalMcp. Include the same arguments in the task. " +
    "Queue a Worker in a local project or managed scratch. Acceptance is not confirmation of execution; report running only when confirmed. Do not retry unconfirmed dispatch before reconciliation. Required project grants block startup pending human approval. Task questions go to the dispatching Bot, which can answer or escalate. Only the human decides approvals. Unobserved results wake the dispatching conversation.",
  parameters: Schema.Struct({
    requestId: RequestId,
    projectId: StartWorkerPayload.fields.projectId,
    goal: StartWorkerPayload.fields.goal,
    completionCondition: StartWorkerPayload.fields.completionCondition,
    requiredArtifacts: StartWorkerPayload.fields.requiredArtifacts,
    prompt: StartWorkerPayload.fields.prompt,
    title: StartWorkerPayload.fields.title,
    modelSelection: StartWorkerPayload.fields.modelSelection,
    explicitSources: Schema.optionalKey(Schema.Array(SourceRevisionRef)),
    allowedSkillIds: StartWorkerPayload.fields.allowedSkillIds,
    externalMcp: Schema.optionalKey(
      Schema.Struct({
        serverId: ExternalMcpTask.fields.serverId,
        version: ExternalMcpTask.fields.version,
        tool: ExternalMcpTask.fields.tool,
        argumentsJson: Schema.String.check(Schema.isMaxLength(16_384)),
      }),
    ),
    targetEnvironmentId: Schema.optionalKey(WorkTargetEnvironmentId),
    remoteProjectId: Schema.optionalKey(StartWorkerPayload.fields.remoteProjectId),
    workspaceStrategy: Schema.optionalKey(WorkWorkspaceStrategy),
  }),
  success: StartWorkerCommandResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SourceAuthorization.SourceAuthorization,
  ],
})
  .annotate(Tool.Title, "Start Worker")
  .annotate(Tool.Strict, true)
  .annotate(ExodusToolCategoryTag, "worker_dispatch")
  .annotate(
    McpSchema.EnabledWhen,
    enabledForExecution(StartWorkerToolName, { allowWorker: false }),
  );

const EXODUS_UI_GRAMMAR = [
  "Grammar: nodes=[[tag,props?,...children],...], state={key:val}. Optional props.id names a node for diagnostics.",
  `Layout: stack({dir?:"v"|"h",gap?:"xs"|"sm"|"md",align?,wrap?}), grid({cols?:1|2|3|4|"auto",gap?}), card({title?,subtitle?,tone?}), tabs({bind?,defaultTab?,items:[{id,label}]}), divider({label?}).`,
  'Display: text({text?,bind?,label?,variant?:"body"|"muted"|"caption"|"title"|"code",mono?,copyable?}), badge({label,tone?}), metric({label,value,unit?,delta?,trend?:"up"|"down"|"neutral",baseline?,ratio?}), table({columns:[{key,label,align?,sortable?,valueType?}],rows:[{rowId,cells}],sortKey?,sortDirKey?,filterKey?,filterable?}), chart({chartType:"line"|"area"|"bar"|"horizontal_bar"|"donut"|"sparkline",labels,series:[{name,values}],unit?}), steps({title?,steps:[{title,status:"done"|"active"|"waiting"|"failed",description?,meta?}]}), excerpt({sourceRef:{sourceId,revision},author:{kind:"user"}|{kind:"bot",botId},snippet,title?,range?}), artifact({sourceRef:{sourceId,revision},title?,summary?,previewMode?:"file"|"diff"|"table"}) (formal source only, not raw file paths).',
  'Interactive: field({name,label,fieldType:"text"|"textarea"|"number"|"select"|"checkbox"|"toggle"|"range",bind,required?,options?:[{value,label}]|string[],min?,max?,step?}), choice({bind,mode:"single"|"multiple",layout?:"list"|"compare",options:[{optionId,label,badge?,description?,summary?,points?,recommended?,disabled?}],min?,max?}), button({label,variant?:"primary"|"secondary"|"ghost",action}).',
  'Actions: ["@Set",k,v]|["@Toggle",k,item?]|["@Reset",k?] (local, 0 RPCs) | ["@Submit",{include?,actionKind?:"submit"|"continue"}] | ["@OpenArtifact",{targetId?,sourceRef?,previewMode?}] | ["@JumpSource",{targetId?,sourceRef?}].',
  "Invalid views are rejected; fix the named field and retry.",
].join(" ");

const RichUiTupleElement = Schema.Union([
  Schema.String,
  Schema.Finite,
  Schema.Boolean,
  Schema.Null,
  Schema.Record(Schema.String, Schema.Unknown),
  Schema.Array(Schema.Unknown),
]);

const ExodusUiTool = Tool.make(ExodusUiToolName, {
  description: `Create a structured interactive view in this conversation using compact Tuple-JSON AST nodes. ${RICH_CONTENT_CHANNEL_SELECTION} ${EXODUS_UI_GRAMMAR}`,
  parameters: Schema.Struct({
    title: Schema.optional(Schema.NullOr(Schema.String)).annotate({
      description: "Optional view title (<=160 chars).",
    }),
    state: Schema.optional(Schema.Record(Schema.String, RichPrimitiveStateValue)).annotate({
      description: "Initial $state key-value map for fields, choices, tabs, and table filters.",
    }),
    nodes: Schema.Array(Schema.Array(RichUiTupleElement)).annotate({
      description: `Tuple-JSON AST root nodes [tag, props?, ...children]. Tags: ${RICH_UI_COMPONENT_KINDS.join(", ")}.`,
    }),
    savedName: Schema.optional(Schema.NullOr(Schema.String)).annotate({
      description: "Optional saved name (<=120 chars) for pinned/reusable lookup.",
    }),
    pinned: Schema.optional(Schema.Boolean).annotate({
      description: "Pin this view in the conversation.",
    }),
    reusable: Schema.optional(Schema.Boolean).annotate({
      description: "Allow cross-conversation reuse (live SourceAuthorization always enforced).",
    }),
  }),
  success: Schema.Struct({
    viewId: RichViewId,
    status: RichViewStatus,
    sourceVersion: EntityVersion,
    summary: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Create structured UI view")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(ExodusToolCategoryTag, "conversation_rich")
  .annotate(McpSchema.EnabledWhen, enabledForExecution(ExodusUiToolName, { allowWorker: true }));

const historyToolDependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  SourceAuthorization.SourceAuthorization,
] as const;

const RequestSecretTool = Tool.make("request_secret", {
  description:
    'Ask for secrets in a private card, one value per single-line input; never combine values in one. Open it, don\'t offer it. Returns one-use `secretRef`, or `delivery: "file"` a file read only in its command, e.g. `adb pair <ip:port> "$(cat <file>)"`. Asked how: call now. Sign-in link: `url`. Pasted secret for child/script: `value`. Never from an old thread.',
  parameters: OrchestratorMcpRequestSecretInput,
  success: OrchestratorMcpRequestSecretResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(Tool.Title, "Request a secret from the user")
  .annotate(Tool.Destructive, false)
  // Claude Code defers MCP tools behind ToolSearch; agents that never load this one ask in chat.
  .annotate(Tool.Meta, { "anthropic/alwaysLoad": true })
  .annotate(ExodusToolCategoryTag, "conversation_core")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const HistorySearchTool = Tool.make(HistorySearchToolName, {
  description:
    "Search your own verifiable past conversations (Main across all Segments, your Forks, and active Rooms) by keyword and optional time range, scope, conversationId, or Segment bindingId. Read-only with zero side effects. Returns Bot-centric hits with canonical exodus://history links and sourceRefs.",
  parameters: BotHistorySearchInput,
  success: BotHistorySearchResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [...historyToolDependencies],
})
  .annotate(Tool.Title, "Search conversation history")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(ExodusToolCategoryTag, "conversation_history")
  .annotate(ExodusToolExposureHintsTag, { allowEphemeralWorker: false })
  .annotate(
    McpSchema.EnabledWhen,
    enabledForExecution(HistorySearchToolName, { allowWorker: false }),
  );

const HistoryReadTool = Tool.make(HistoryReadToolName, {
  description:
    "Paginate raw historical messages in one authorized conversation (your Main across all Segments, one of your Forks, or an active Room) with optional Segment bindingId and time bounds. Read-only with zero side effects.",
  parameters: BotHistoryReadInput,
  success: BotHistoryReadResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [...historyToolDependencies],
})
  .annotate(Tool.Title, "Read conversation history")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(ExodusToolCategoryTag, "conversation_history")
  .annotate(ExodusToolExposureHintsTag, { allowEphemeralWorker: false })
  .annotate(
    McpSchema.EnabledWhen,
    enabledForExecution(HistoryReadToolName, { allowWorker: false }),
  );

const HistoryContextTool = Tool.make(HistoryContextToolName, {
  description:
    "Expand surrounding messages before and after a specific history target identified by sourceId, (conversationId + bindingId + turnItemId), (conversationId + roomSeq), or (conversationId + messageId). Read-only with zero side effects.",
  parameters: BotHistoryContextInput,
  success: BotHistoryContextResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [...historyToolDependencies],
})
  .annotate(Tool.Title, "Read history context")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(ExodusToolCategoryTag, "conversation_history")
  .annotate(ExodusToolExposureHintsTag, { allowEphemeralWorker: false })
  .annotate(
    McpSchema.EnabledWhen,
    enabledForExecution(HistoryContextToolName, { allowWorker: false }),
  );

const MatterTool = Tool.make(MatterToolName, {
  description:
    "Set snapshotId, progress and next to null to list approved snapshots and ongoing collaborations. Use snapshotId to read a frozen copy or propose progress or next for review. For live fields use collaborationId without a snapshot. To append progress or replace next directly, supply the current expectedVersion and only permitted changes. Re-read after a conflict.",
  parameters: Schema.Struct({
    snapshotId: Schema.NullOr(Schema.NonEmptyString),
    collaborationId: Schema.optionalKey(Schema.NonEmptyString),
    expectedVersion: Schema.optionalKey(PositiveInt),
    ...MatterSuggestion.fields,
  }),
  success: Schema.Array(
    Schema.Union([
      Schema.Struct({
        snapshotId: Schema.String,
        title: Schema.String,
        text: Schema.NullOr(MatterText),
        pending: Schema.Boolean,
      }),
      Schema.Struct({
        collaborationId: Schema.String,
        version: PositiveInt,
        fields: Schema.Struct({
          title: Schema.optionalKey(MatterText.fields.title),
          goal: Schema.optionalKey(MatterText.fields.goal),
          decisions: Schema.optionalKey(MatterText.fields.decisions),
          progress: Schema.optionalKey(MatterText.fields.progress),
          next: Schema.optionalKey(MatterText.fields.next),
          questions: Schema.optionalKey(MatterText.fields.questions),
        }),
        permissions: Schema.Struct({ appendProgress: Schema.Boolean, replaceNext: Schema.Boolean }),
      }),
    ]),
  ),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SourceAuthorization.SourceAuthorization,
    SqlClient.SqlClient,
    OrchestrationEventStore,
  ],
})
  .annotate(Tool.Title, "Review shared matters")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, false)
  .annotate(ExodusToolCategoryTag, "project_orchestration")
  .annotate(McpSchema.EnabledWhen, enabledForExecution(MatterToolName, { allowWorker: false }));

const OrganizeDocumentsTool = Tool.make(OrganizeDocumentsToolName, {
  description:
    "Both null: list your daily documents. Set or clear the logical folder by documentId (null clears). Paths, content and sharing stay unchanged.",
  parameters: Schema.Struct({
    documentId: Schema.NullOr(Schema.NonEmptyString),
    folder: Schema.NullOr(Schema.NonEmptyString),
  }),
  success: Schema.Array(
    Schema.Struct({
      documentId: Schema.String,
      title: Schema.String,
      folder: Schema.NullOr(Schema.String),
    }),
  ),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SourceAuthorization.SourceAuthorization,
    SqlClient.SqlClient,
  ],
})
  .annotate(Tool.Title, "Organize daily files")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, false)
  .annotate(ExodusToolCategoryTag, "project_orchestration")
  .annotate(
    McpSchema.EnabledWhen,
    enabledForExecution(OrganizeDocumentsToolName, { allowWorker: false }),
  );

const RequestProjectAccessTool = Tool.make(RequestProjectAccessToolName, {
  description:
    "Request user approval to access a local folder or project on this host (registered or unregistered). Use this instead of exodus_remote_workspace_read when the user asks you to inspect or work in a local directory you cannot read yet. Never grants access automatically; waits for user approval.",
  parameters: Schema.Struct({
    path: Schema.NonEmptyString.annotate({
      description: "Absolute local directory path on this host.",
    }),
    access: Schema.optionalKey(Schema.Literals(["read", "work"])).annotate({
      description: "Requested level: 'read' (default) or 'work' (read & write).",
    }),
    reason: Schema.NonEmptyString.annotate({
      description: "Concise reason shown to the user in the approval prompt.",
    }),
  }),
  success: RequestProjectAccessResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SourceAuthorization.SourceAuthorization,
    SqlClient.SqlClient,
  ],
})
  .annotate(Tool.Title, "Request folder access")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, false)
  .annotate(ExodusToolCategoryTag, "conversation_core")
  .annotate(
    McpSchema.EnabledWhen,
    enabledForExecution(RequestProjectAccessToolName, { allowWorker: false }),
  );

export const ExodusToolkit = Toolkit.make(
  MatterTool,
  OrganizeDocumentsTool,
  UpdateSelfAgreementTool,
  UpdateSelfHabitsTool,
  CreateBotsTool,
  ListBotModelsTool,
  StartWorkerTool,
  RequestProjectAccessTool,
  RoomInviteMemberTool,
  RoomInviteRosterTool,
  RoomReplyToInviterTool,
  ExodusUiTool,
  HistorySearchTool,
  HistoryReadTool,
  HistoryContextTool,
  EventSearchTool,
  EventReadTool,
  RequestSecretTool,
);

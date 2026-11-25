import { OrchestratorMcpFailure, ProjectId } from "@exodus/contracts";
import {
  BatchCreateBotsPayload,
  BotBatchCreateResultCard,
  CreateBotsToolName,
  PERSONA_SELF_WRITE_TOOL_DESCRIPTION,
  PersonaDocumentWriteResult,
  Revision,
  SourceId,
  SourceRevisionRef,
  StartWorkerPayload,
  StartWorkerResult,
  BotId,
  RequestId,
  UpdateSelfAgreementToolName,
  UpdateSelfHabitsToolName,
} from "@exodus/contracts/exodus";
import { isExodusMcpToolAllowed } from "@exodus/provider-pi/server/toolCeiling";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as Context from "effect/Context";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ThreadManagementService from "../../orchestration-v2/threads/ThreadManagementService.ts";
import * as SourceAuthorization from "../authorization/SourceAuthorization.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { BotService } from "../bots/BotService.ts";
import * as PersonaDocuments from "../persona/PersonaDocuments.ts";

const personaWriteDependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  PersonaDocuments.PersonaDocuments,
  SourceAuthorization.SourceAuthorization,
  SqlClient.SqlClient,
] as const;

const UpdateSelfAgreementTool = Tool.make(UpdateSelfAgreementToolName, {
  description: `Update this Bot's long-term collaboration agreements. ${PERSONA_SELF_WRITE_TOOL_DESCRIPTION} Requires expectedRevision for optimistic concurrency and the human message's source.sourceId as sourceRef.`,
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
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const UpdateSelfHabitsTool = Tool.make(UpdateSelfHabitsToolName, {
  description: `Update this Bot's long-term behavior habits. ${PERSONA_SELF_WRITE_TOOL_DESCRIPTION} Requires expectedRevision for optimistic concurrency.`,
  parameters: Schema.Struct({
    expectedRevision: Schema.NullOr(Revision),
    change: Schema.String,
  }),
  success: PersonaDocumentWriteResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [...personaWriteDependencies],
})
  .annotate(Tool.Title, "Update self-habits")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const CreateBotsTool = Tool.make(CreateBotsToolName, {
  description:
    "Create persistent Bots only when a human explicitly requests it. Pass the message's source.sourceId as sourceRef. Use a stable batchRequestId and item keys. To retry, reuse sourceRef and batchRequestId, set retryFailedOnly, and send corrected failed items with their original keys.",
  parameters: Schema.Struct({ ...BatchCreateBotsPayload.fields, sourceRef: SourceId }),
  success: BotBatchCreateResultCard,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SourceAuthorization.SourceAuthorization,
    BotService,
  ],
})
  .annotate(Tool.Title, "Create Bots")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, true)
  .annotate(
    McpSchema.EnabledWhen,
    McpToolAccess.onlyFromCallingThreadWhen(() => {
      const fiber = Fiber.getCurrent();
      const scope =
        fiber && Context.getOrUndefined(fiber.context, McpInvocationContext.McpInvocationContext);
      return (
        scope?.thread?.execution !== undefined &&
        scope.executionKind !== "ephemeral_worker" &&
        scope.executionToolIds !== undefined &&
        isExodusMcpToolAllowed(scope.executionToolIds, CreateBotsToolName)
      );
    }),
  );

export const StartWorkerToolName = "exodus_start_worker";
export const WorkerGrantRequired = Schema.Struct({
  kind: Schema.Literal("project_grant_required"),
  botId: BotId,
  projectId: ProjectId,
});

const StartWorkerTool = Tool.make(StartWorkerToolName, {
  description:
    "Start a background Worker in a granted local project or managed scratch. Completion and questions do not wake this Run.",
  parameters: Schema.Struct({
    requestId: RequestId,
    projectId: StartWorkerPayload.fields.projectId,
    goal: StartWorkerPayload.fields.goal,
    completionCondition: StartWorkerPayload.fields.completionCondition,
    prompt: StartWorkerPayload.fields.prompt,
    title: StartWorkerPayload.fields.title,
    modelSelection: StartWorkerPayload.fields.modelSelection,
    explicitSources: Schema.optionalKey(Schema.Array(SourceRevisionRef)),
    allowedSkillIds: StartWorkerPayload.fields.allowedSkillIds,
  }),
  success: Schema.Union([StartWorkerResult, WorkerGrantRequired]),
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
  .annotate(
    McpSchema.EnabledWhen,
    McpToolAccess.onlyFromCallingThreadWhen(() => {
      const fiber = Fiber.getCurrent();
      const scope =
        fiber && Context.getOrUndefined(fiber.context, McpInvocationContext.McpInvocationContext);
      return (
        scope?.thread?.execution !== undefined &&
        scope.executionKind !== "ephemeral_worker" &&
        scope.executionToolIds !== undefined &&
        isExodusMcpToolAllowed(scope.executionToolIds, StartWorkerToolName)
      );
    }),
  );

export const ExodusToolkit = Toolkit.make(
  UpdateSelfAgreementTool,
  UpdateSelfHabitsTool,
  CreateBotsTool,
  StartWorkerTool,
);

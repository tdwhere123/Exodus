import { OrchestratorMcpFailure } from "@t3tools/contracts";
import {
  PERSONA_SELF_WRITE_TOOL_DESCRIPTION,
  PersonaDocumentWriteResult,
  Revision,
  SourceId,
  UpdateSelfAgreementToolName,
  UpdateSelfHabitsToolName,
} from "@t3tools/contracts/exodus";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ThreadManagementService from "../../orchestration-v2/threads/ThreadManagementService.ts";
import * as SourceAuthorization from "../authorization/SourceAuthorization.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as PersonaDocuments from "../persona/PersonaDocuments.ts";

const personaWriteDependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  PersonaDocuments.PersonaDocuments,
  SourceAuthorization.SourceAuthorization,
  SqlClient.SqlClient,
] as const;

const UpdateSelfAgreementTool = Tool.make(UpdateSelfAgreementToolName, {
  description: `Update this Bot's long-term collaboration agreements. ${PERSONA_SELF_WRITE_TOOL_DESCRIPTION} Requires expectedRevision for optimistic concurrency and sourceRef of a real human user message.`,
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

export const ExodusToolkit = Toolkit.make(UpdateSelfAgreementTool, UpdateSelfHabitsTool);

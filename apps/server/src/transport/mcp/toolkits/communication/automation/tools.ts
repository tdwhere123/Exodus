import {
  AutomationDraftInput,
  AutomationDraftProposalResult,
  AutomationProposalToolName,
} from "@exodus/contracts/automation";
import { OrchestratorMcpFailure } from "@exodus/contracts/protocol/mcp";
import * as SqlClient from "effect/sql/SqlClient";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import { SourceAuthorization } from "../../../../../access/disclosure/SourceAuthorization.ts";
import { CommandAdmission } from "../../../../../execution/binding/CommandAdmission.ts";
import { ThreadManagementService } from "../../../../../execution/threads/ThreadManagementService.ts";
import { McpInvocationContext } from "../../../../../protocol/command/McpInvocationContext.ts";
import { ExodusToolCategoryTag } from "../../../../../access/tool-policy/toolCatalog.ts";
import { enabledForExecution } from "../../../access/executionToolAccess.ts";

const AutomationProposalTool = Tool.make(AutomationProposalToolName, {
  description:
    "Propose a recurring or one-time automation, using a time schedule or an authorized existing subscription. Optional workflow proposal. No execution or new listener until the user approves. For fixed_time use Host local HH:MM; once needs offset. Only the current Bot and conversation.",
  parameters: AutomationDraftInput,
  success: AutomationDraftProposalResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext,
    SourceAuthorization,
    CommandAdmission,
    SqlClient.SqlClient,
    ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Propose automation")
  .annotate(Tool.Destructive, false)
  .annotate(ExodusToolCategoryTag, "project_orchestration")
  .annotate(
    McpSchema.EnabledWhen,
    enabledForExecution(AutomationProposalToolName, { allowWorker: false }),
  );

export const AutomationProposalToolkit = Toolkit.make(AutomationProposalTool);

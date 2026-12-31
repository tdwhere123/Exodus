import {
  AutomationProposalToolInput,
  AutomationProposalToolResult,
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
    "Propose a recurring or one-time automation, using a time schedule or an authorized existing subscription. Optional workflow proposal. No execution or new listener until the user approves. For fixed_time use Host local HH:MM; once needs offset. Only the current Bot and conversation. To examine editable owned automations use {inspectOwned:true}. To propose a change, use {edit:{ruleId,expectedVersion,patch:{title?,prompt?,maxRunsPerHour?}}}. Only a current owned rule’s title, existing Worker prompt, or reduced hourly run limit may change. Trigger, Workflow version, tools and permissions never change. A proposal does not modify the rule before human approval. For a personal listener without automatic work, use {observe:{title,source:{kind:'host_perception',condition:'notices' or memory thresholds}}} or {observe:{title,source:{kind:'schedule',schedule}}}. Memory conditions require belowBytes,belowSeconds,recoverBytes,recoverSeconds. Only the server executing this Main Bot is observed, and no new read permission or automatic work is granted. Issue, PR, and Webhook listeners are not supported by this proposal yet.",
  parameters: AutomationProposalToolInput,
  success: AutomationProposalToolResult,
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

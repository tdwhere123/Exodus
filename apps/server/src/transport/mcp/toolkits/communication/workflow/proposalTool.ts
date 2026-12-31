import {
  WorkflowPlan,
  WorkflowPlanProposalRef,
  WorkflowPlanProposalToolName,
} from "@exodus/contracts/workflow";
import { OrchestratorMcpFailure } from "@exodus/contracts/protocol/mcp";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import { McpSchema, Tool } from "effect/ai";
import { ExodusToolCategoryTag } from "../../../../../access/tool-policy/toolCatalog.ts";
import { SourceAuthorization } from "../../../../../access/disclosure/SourceAuthorization.ts";
import { CommandAdmission } from "../../../../../execution/binding/CommandAdmission.ts";
import { ProviderRegistry } from "../../../../../execution/provider/registry/ProviderRegistry.ts";
import { RichContentService } from "../../../../../content/rich/richContentService.ts";
import { WorkflowDefinitions } from "../../../../../workflow/run/WorkflowRuntime.ts";
import { proposeWorkflowPlan } from "../../../../../workflow/run/workflowPlanProposal.ts";
import { McpInvocationContext } from "../../../../../protocol/command/McpInvocationContext.ts";
import * as ThreadManagementService from "../../../../../execution/threads/ThreadManagementService.ts";
import { enabledForExecution } from "../../../access/executionToolAccess.ts";

export const WorkflowProposalTool = Tool.make(WorkflowPlanProposalToolName, {
  description:
    "Propose a structured workflow for human review. Use a new version, your own Bot for Worker steps, and connected earlier steps. Cannot register, run, or enable anything.",
  parameters: Schema.Struct({ plan: WorkflowPlan }),
  success: Schema.Struct({ ref: WorkflowPlanProposalRef, status: Schema.Literal("pending") }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [McpInvocationContext, ThreadManagementService.ThreadManagementService],
})
  .annotate(Tool.Title, "Propose workflow")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, false)
  .annotate(ExodusToolCategoryTag, "conversation_rich")
  .annotate(
    McpSchema.EnabledWhen,
    enabledForExecution(WorkflowPlanProposalToolName, { allowWorker: false }),
  );

export const invokeWorkflowProposal = Effect.fn("ExodusMcp.workflowProposal")(function* (input: {
  readonly plan: WorkflowPlan;
}) {
  const sourceAuth = Option.getOrUndefined(yield* Effect.serviceOption(SourceAuthorization));
  const rich = Option.getOrUndefined(yield* Effect.serviceOption(RichContentService));
  const definitions = Option.getOrUndefined(yield* Effect.serviceOption(WorkflowDefinitions));
  const admission = Option.getOrUndefined(yield* Effect.serviceOption(CommandAdmission));
  const registry = Option.getOrUndefined(yield* Effect.serviceOption(ProviderRegistry));
  if (!sourceAuth || !rich || !definitions || !admission || !registry)
    return yield* new OrchestratorMcpFailure({
      code: "orchestration_error",
      message: "Workflow proposals are unavailable.",
    });
  return yield* proposeWorkflowPlan(input).pipe(
    Effect.provideService(SourceAuthorization, sourceAuth),
    Effect.provideService(RichContentService, rich),
    Effect.provideService(WorkflowDefinitions, definitions),
    Effect.provideService(CommandAdmission, admission),
    Effect.provideService(ProviderRegistry, registry),
  );
});

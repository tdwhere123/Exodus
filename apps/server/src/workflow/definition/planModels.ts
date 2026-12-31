import type { WorkflowPlan } from "@exodus/contracts/workflow";
import * as Effect from "effect/Effect";

import { evaluateBotModelReadiness } from "../../bot/readiness/botModelReadiness.ts";
import { ProviderRegistry } from "../../execution/provider/registry/ProviderRegistry.ts";
import { WorkflowAgentError } from "../step/WorkflowAgents.ts";

// Preflight only explicit model choices. Worker admission independently revalidates the
// live catalog, Bot authorization and frozen execution scope at the actual workspace.
export const validateWorkflowPlanModels = Effect.fn("WorkflowPlan.validateModels")(function* (
  plan: WorkflowPlan,
) {
  if (!plan.nodes.some((node) => node.modelSelection !== undefined)) return;
  if (plan.botId === null)
    return yield* new WorkflowAgentError({ reason: "A Worker model requires an assigned Bot." });
  const providers = yield* ProviderRegistry;
  const catalog = yield* providers.getProviders;
  for (const node of plan.nodes) {
    const selection = node.modelSelection;
    if (selection === undefined) continue;
    const readiness = evaluateBotModelReadiness(
      { botId: plan.botId, defaultModel: selection },
      catalog,
      null,
      "off",
    );
    if (
      readiness.status !== "ready" ||
      readiness.model?.instanceId !== selection.instanceId ||
      readiness.model.model !== selection.model
    ) {
      return yield* new WorkflowAgentError({
        reason: `Worker step ${node.id} has an unavailable model or reasoning setting.`,
      });
    }
  }
});

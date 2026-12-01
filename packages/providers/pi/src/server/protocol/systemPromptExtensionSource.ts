import {
  EXECUTION_CONTEXT_ACK_PATH,
  EXECUTION_CONTEXT_PATH,
} from "@exodus/provider-core/server/mcpSession";

/**
 * Registers the `before_agent_start` system-prompt assembly hook inside the Pi MCP extension.
 * Protected Exodus runs replace Pi's default coding-agent preamble with the Run-bound
 * `stablePrefix` while preserving Pi's native `project_context`, `skills`, and `cwd` sections.
 */
export const SYSTEM_PROMPT_EXTENSION_SOURCE = `\
  const contextRequest = (path: string, deliveryId?: string) => fetch(new URL(path, endpoint), {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    ...(deliveryId === undefined ? {} : { body: JSON.stringify({ deliveryId }) }),
    signal: AbortSignal.timeout(5_000),
  });

  // Keep guidance in the system prompt so leading slash commands still expand.
  pi.on("before_agent_start", async (event, ctx) => {
    reconcileDiscovery(ctx);
    let deliveryId: string | undefined;
    const sections = event.systemPromptOptions?.sections;
    const useSections = sections && typeof sections === "object" && event.systemPromptOptions?.forceSystemPrompt === undefined;
    let assembled: { systemPrompt: string } | undefined;
    if (requiresGuard) {
      const response = await contextRequest(${JSON.stringify(EXECUTION_CONTEXT_PATH)});
      if (response.status !== 200) throw new Error("Exodus Run context delivery failed.");
      const context = await response.json();
      if (typeof context?.stablePrefix !== "string" || typeof context.deliveryId !== "string") {
        throw new Error("Exodus Run context is invalid.");
      }
      deliveryId = context.deliveryId;
      // Protected Exodus runs replace Pi's coding-agent preamble with Exodus's minimal
      // stablePrefix while preserving Pi's native project_context, skills, and cwd sections.
      if (useSections && !event.systemPromptOptions?.customPrompt) {
        event.systemPromptOptions.customPrompt = context.stablePrefix;
        delete sections.exodus_orchestration;
      } else if (useSections) {
        sections.exodus_context = context.stablePrefix;
      } else if (event.systemPromptOptions?.forceSystemPrompt !== undefined) {
        assembled = { systemPrompt: event.systemPrompt + "\\n\\n" + context.stablePrefix };
      } else {
        assembled = { systemPrompt: context.stablePrefix };
      }
    } else {
      const extra = ORCHESTRATION_INSTRUCTIONS + "\\n\\n" + PULL_REQUEST_LINKING_INSTRUCTIONS;
      if (useSections) sections.exodus_orchestration = extra;
      else assembled = { systemPrompt: event.systemPrompt + "\\n\\n" + extra };
    }
    if (deliveryId !== undefined) {
      const response = await contextRequest(${JSON.stringify(EXECUTION_CONTEXT_ACK_PATH)}, deliveryId);
      if (response.status !== 204) throw new Error("Exodus Run context acknowledgement failed.");
    }
    return assembled;
  });`;

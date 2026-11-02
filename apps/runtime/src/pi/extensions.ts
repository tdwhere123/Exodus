import {
  createRegistry,
  defineExtension,
  defineTool,
  section,
  type Extension,
  type Registry,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { Type } from "@earendil-works/pi-ai";

/**
 * Build a registry and install extensions. Conversation allowlists stay explicit
 * via Conversation.configure({ extensions, tools }) — registry.install alone
 * must not expand an already-configured allowlist (upstream probe).
 */
export function buildRegistry(extensions: readonly Extension[] = []): Registry {
  const registry = createRegistry();
  for (const ext of extensions) registry.install(ext);
  return registry;
}

/** Minimal prompt section following Pi section shape (not full coding CLI/TUI). */
export function basePromptExtension(): Extension {
  return defineExtension({
    name: "exodus.base-prompt",
    sections: [
      section(
        "exodus_identity",
        () =>
          "You are an Exodus runtime agent. Follow current authorization and task constraints.",
      ),
    ],
  });
}

/** No-op ping tool for delivery/lifecycle probes. */
export function pingTool(): ToolRegistration {
  return defineTool({
    name: "exodus_ping",
    description: "Return pong; pure read for lifecycle probes.",
    parameters: Type.Object({ note: Type.Optional(Type.String()) }),
    replay: "safe",
    execute: async (args) => ({
      output: [{ type: "text", text: `pong:${args.note ?? ""}` }],
    }),
  });
}

export function pingExtension(tool: ToolRegistration = pingTool()): Extension {
  return defineExtension({
    name: "exodus.ping",
    tools: [tool],
  });
}

export { defineExtension, defineTool, section, createRegistry };

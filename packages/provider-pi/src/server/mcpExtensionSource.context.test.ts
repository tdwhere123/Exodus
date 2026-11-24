// @effect-diagnostics nodeBuiltinImport:off -- Pi extensions run outside Effect; these tests exercise their native filesystem boundary.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeModule from "node:module";
import * as NodeVM from "node:vm";
import { assert, describe, it } from "@effect/vitest";

import {
  PI_T3_EXODUS_CONTEXT_COMMAND,
  PI_T3_MCP_EXTENSION_SOURCE,
  T3_MCP_BEARER_ENV,
  T3_MCP_URL_ENV,
  T3_PI_MCP_EXTENSION_PATH_ENV,
  T3_PI_RUNTIME_MODE_ENV,
  T3_PI_TOOL_CEILING_ENV,
} from "./mcpExtensionSource.ts";

type CommandHandler = (args: string) => Promise<void>;

type AgentStartHook = (
  event: {
    systemPrompt: string;
    systemPromptOptions?: { sections?: Record<string, string> | null };
  },
  ctx: {
    isProjectTrusted?: () => boolean;
    ui: { notify: (message: string, severity: string) => void };
  },
) => Promise<{ systemPrompt: string } | undefined>;

type ToolCallHook = (
  event: { toolName: string; input: object },
  ctx: { ui: { confirm: (title: string, detail?: string) => Promise<boolean> } },
) => Promise<{ block: true; reason: string } | undefined>;

async function loadExtension(env: NodeJS.ProcessEnv = {}, options: { mcp?: boolean } = {}) {
  const handlers = new Map<string, unknown>();
  const commands = new Map<string, CommandHandler>();
  const source = NodeModule.stripTypeScriptTypes(
    PI_T3_MCP_EXTENSION_SOURCE.replace(/^import .*;$/gm, "").replace(
      "export default async function",
      "async function",
    ),
  );
  const processEnv = options.mcp
    ? {
        [T3_MCP_URL_ENV]: "http://fixture.invalid/mcp",
        [T3_MCP_BEARER_ENV]: "fixture-token",
        ...env,
      }
    : env;
  await NodeVM.runInNewContext(`${source}\nt3McpExtension(pi)`, {
    process: { env: processEnv },
    AbortSignal,
    NodeCrypto,
    NodeFSP,
    NodePath,
    Type: { Unsafe: (schema: unknown) => schema },
    stripFrontmatter: (content: string) => content,
    fetch: async (
      _url: string,
      transport: { body: string; headers: Record<string, string>; signal?: AbortSignal },
    ) => {
      transport.signal?.throwIfAborted();
      const request = JSON.parse(transport.body) as { id: number; method: string };
      const result = request.method === "tools/list" ? { tools: [] } : {};
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }), {
        headers: { "content-type": "application/json" },
      });
    },
    pi: {
      on: (name: string, handler: unknown) => handlers.set(name, handler),
      registerCommand: (name: string, options: { handler: CommandHandler }) =>
        commands.set(name, options.handler),
      registerTool: () => undefined,
      getActiveTools: () => [],
      setActiveTools: () => undefined,
      getAllTools: () => [],
    },
  });
  return { handlers, commands };
}

describe("Pi Exodus context command", () => {
  it("appends a prefix loaded from the extension directory", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exodus-context-"));
    try {
      const extensionPath = NodePath.join(root, "pi-t3-mcp-extension.ts");
      const prefixPath = NodePath.join(root, "prefix.txt");
      await NodeFSP.writeFile(prefixPath, "## identity_and_scene\nstable prefix");
      const { handlers, commands } = await loadExtension(
        { [T3_PI_MCP_EXTENSION_PATH_ENV]: extensionPath },
        { mcp: true },
      );
      const setPrefix = commands.get(PI_T3_EXODUS_CONTEXT_COMMAND);
      assert.isDefined(setPrefix);
      await setPrefix!(prefixPath);
      const hook = handlers.get("before_agent_start") as AgentStartHook;
      const sections: Record<string, string> = {};
      assert.isUndefined(
        await hook(
          { systemPrompt: "base", systemPromptOptions: { sections } },
          { isProjectTrusted: () => true, ui: { notify: assert.fail } },
        ),
      );
      assert.include(sections.t3_code_orchestration, "## identity_and_scene\nstable prefix");
    } finally {
      await NodeFSP.rm(root, { recursive: true });
    }
  });

  it("clears the prefix when the path escapes the extension directory", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exodus-context-"));
    try {
      const extensionPath = NodePath.join(root, "pi-t3-mcp-extension.ts");
      const prefixPath = NodePath.join(root, "prefix.txt");
      await NodeFSP.writeFile(prefixPath, "should not leak");
      const { handlers, commands } = await loadExtension(
        { [T3_PI_MCP_EXTENSION_PATH_ENV]: extensionPath },
        { mcp: true },
      );
      const setPrefix = commands.get(PI_T3_EXODUS_CONTEXT_COMMAND)!;
      await setPrefix(prefixPath);
      await setPrefix("/etc/passwd");
      const hook = handlers.get("before_agent_start") as AgentStartHook;
      const sections: Record<string, string> = {};
      await hook(
        { systemPrompt: "base", systemPromptOptions: { sections } },
        { isProjectTrusted: () => true, ui: { notify: assert.fail } },
      );
      assert.notInclude(sections.t3_code_orchestration ?? "", "should not leak");
    } finally {
      await NodeFSP.rm(root, { recursive: true });
    }
  });
});

describe("Pi persona self-write permission", () => {
  it("blocks persona writes outside the ceiling before full-access", async () => {
    const { handlers } = await loadExtension({
      [T3_PI_RUNTIME_MODE_ENV]: "full-access",
      [T3_PI_TOOL_CEILING_ENV]: "[]",
    });
    const hook = handlers.get("tool_call") as ToolCallHook;
    for (const toolName of [
      "mcp__t3-code__update_self_agreement",
      "mcp__t3-code__update_self_habits",
      "mcp__t3_code__update_self_agreement",
    ]) {
      assert.deepInclude(
        await hook({ toolName, input: {} }, { ui: { confirm: async () => assert.fail() } }),
        { block: true, reason: toolName + " is outside the Pi tool ceiling." },
      );
    }
  });

  it("allows persona writes after the ceiling without a confirmation prompt", async () => {
    const { handlers } = await loadExtension({
      [T3_PI_RUNTIME_MODE_ENV]: "approval-required",
      [T3_PI_TOOL_CEILING_ENV]: JSON.stringify([
        "mcp__t3-code__update_self_agreement",
        "mcp__t3-code__update_self_habits",
        "bash",
      ]),
    });
    const hook = handlers.get("tool_call") as ToolCallHook;
    const confirmations: string[] = [];
    const ctx = {
      ui: {
        confirm: async (title: string) => {
          confirmations.push(title);
          return false;
        },
      },
    };
    assert.isUndefined(
      await hook({ toolName: "mcp__t3-code__update_self_agreement", input: {} }, ctx),
    );
    assert.isUndefined(
      await hook({ toolName: "mcp__t3_code__update_self_habits", input: {} }, ctx),
    );
    const denied = await hook({ toolName: "bash", input: {} }, ctx);
    assert.equal(denied?.block, true);
    assert.deepEqual(confirmations, ["Allow bash?"]);
  });
});

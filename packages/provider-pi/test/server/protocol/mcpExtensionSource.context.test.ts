// @effect-diagnostics nodeBuiltinImport:off -- Pi extensions run outside Effect; these tests exercise their native filesystem boundary.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeModule from "node:module";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeVM from "node:vm";
import * as NodeURL from "node:url";
import { assert, describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@exodus/shared/HostProcess";

import {
  PI_EXODUS_MCP_EXTENSION_SOURCE,
  EXODUS_MCP_BEARER_ENV,
  EXODUS_MCP_URL_ENV,
  EXODUS_PI_MCP_EXTENSION_PATH_ENV,
  EXODUS_PI_REQUIRE_GUARD_ENV,
  EXODUS_PI_RUNTIME_MODE_ENV,
  EXODUS_PI_TOOL_CEILING_ENV,
} from "../../../src/server/protocol/mcpExtensionSource.ts";
import { PROTECTED_HOME_EXTENSION_SOURCE } from "../../../src/server/protocol/protectedHomeExtensionSource.ts";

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
  ctx: { cwd?: string; ui: { confirm: (title: string, detail?: string) => Promise<boolean> } },
) => Promise<{ block: true; reason: string } | undefined>;

type BashExecutor = (
  command: string,
  cwd: string,
  options: { signal?: AbortSignal },
) => Promise<unknown>;

async function loadExtension(
  env: NodeJS.ProcessEnv = {},
  options: {
    mcp?: boolean;
    tools?: ReadonlyArray<string>;
    installedPath?: string;
    cwd?: string;
    home?: string;
    context?: (route: string, body: string | undefined) => Response;
    resource?: (request: { action: string }, signal?: AbortSignal) => Promise<unknown>;
  } = {},
) {
  const handlers = new Map<string, unknown>();
  const commands = new Map<string, CommandHandler>();
  let bash: BashExecutor | undefined;
  const registered: Array<{ name: string; sourceInfo: { path: string } }> = [];
  const source = NodeModule.stripTypeScriptTypes(
    PI_EXODUS_MCP_EXTENSION_SOURCE.replace(/^import .*;$/gm, "").replace(
      "export default async function",
      "async function",
    ),
  );
  const processEnv = options.mcp
    ? {
        [EXODUS_MCP_URL_ENV]: "http://fixture.invalid/mcp",
        [EXODUS_MCP_BEARER_ENV]: "fixture-token",
        ...env,
      }
    : env;
  await NodeVM.runInNewContext(`${source}\nexodusMcpExtension(pi)`, {
    process: {
      env: processEnv,
      platform: HostProcess.Platform.defaultValue(),
      cwd: () => options.cwd ?? "/fixture",
    },
    createBashToolDefinition: (_cwd: string, options: { operations: { exec: BashExecutor } }) => {
      bash = options.operations.exec;
      return { name: "bash" };
    },
    AbortController,
    AbortSignal,
    NodeTimers: NodeTimersPromises,
    URL,
    ...(options.context === undefined
      ? {}
      : {
          __exodusTransportGuard: {
            bridgeToken: () => "fixture-token",
            enableBridge: () => undefined,
            resource: options.resource,
          },
        }),
    NodeCrypto,
    NodeFS,
    NodeFSP,
    NodeOS: { homedir: () => options.home ?? "/fixture/home" },
    NodePath,
    fileURLToPath: NodeURL.fileURLToPath,
    Type: { Unsafe: (schema: unknown) => schema, Object: () => ({ type: "object" }) },
    stripFrontmatter: (content: string) => content,
    fetch: async (
      url: string | URL,
      transport: { body: string; headers: Record<string, string>; signal?: AbortSignal },
    ) => {
      transport.signal?.throwIfAborted();
      const route = new URL(url).pathname;
      if (route !== "/mcp" && options.context !== undefined)
        return options.context(route, transport.body);
      const request = JSON.parse(transport.body) as { id: number; method: string };
      const result =
        request.method === "tools/list"
          ? { tools: options.tools?.map((name) => ({ name })) ?? [] }
          : {};
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }), {
        headers: { "content-type": "application/json" },
      });
    },
    pi: {
      on: (name: string, handler: unknown) => handlers.set(name, handler),
      registerCommand: (name: string, options: { handler: CommandHandler }) =>
        commands.set(name, options.handler),
      registerMcpServer: () => undefined,
      registerTool: (tool: { name: string }) =>
        registered.push({
          name: tool.name,
          sourceInfo: { path: options.installedPath ?? "/fixture/bridge.ts" },
        }),
      getActiveTools: () => [],
      setActiveTools: () => undefined,
      getAllTools: () => registered,
    },
  });
  return { handlers, commands, bash };
}

describe("protected Pi filesystem paths", () => {
  it.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "guards native tool paths and builds Bash masks against the isolated home filesystem",
    async () => {
      const temporary = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-protected-home-"));
      try {
        const root = await NodeFSP.realpath(temporary);
        const home = NodePath.join(root, "home");
        const homeAlias = NodePath.join(root, "home-alias");
        const cwd = NodePath.join(home, "workspace");
        await NodeFSP.mkdir(cwd, { recursive: true });
        await NodeFSP.symlink(home, homeAlias);
        const envTarget = NodePath.join(root, "env-target");
        await NodeFSP.writeFile(envTarget, "fixture");
        await NodeFSP.symlink(envTarget, NodePath.join(home, ".env.local"));
        await NodeFSP.writeFile(NodePath.join(home, ".env"), "fixture");
        await NodeFSP.writeFile(NodePath.join(cwd, ".env"), "workspace");

        const dirs = [".t3", ".pi", ".codex", ".claude"];
        for (const [index, name] of dirs.entries()) {
          const target = NodePath.join(home, name);
          await NodeFSP.mkdir(target);
          await NodeFSP.writeFile(NodePath.join(target, "sentinel"), "fixture");
          await NodeFSP.symlink(target, NodePath.join(cwd, "state-" + index));
        }
        await NodeFSP.symlink(NodePath.join(homeAlias, ".env"), NodePath.join(cwd, "host-env"));
        await NodeFSP.symlink(NodePath.join(home, "missing"), NodePath.join(cwd, "unresolved"));

        const env = {
          HOME: homeAlias,
          [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
          [EXODUS_PI_RUNTIME_MODE_ENV]: "full-access",
        };
        const { handlers } = await loadExtension(env, {
          home,
          cwd,
          mcp: true,
          context: () => new Response(null, { status: 204 }),
        });
        const hook = handlers.get("tool_call") as ToolCallHook;
        const ctx = {
          ui: {
            confirm: async () => {
              throw new Error("Unexpected approval");
            },
          },
        };
        for (const [index, name] of dirs.entries()) {
          for (const toolName of ["read", "write", "edit", "grep", "find", "ls"]) {
            const suffix = ["find", "ls"].includes(toolName) ? "" : "/sentinel";
            for (const path of ["~/" + name + suffix, "state-" + index + suffix]) {
              expect(await hook({ toolName, input: { path } }, ctx)).toMatchObject({ block: true });
            }
          }
          for (const toolName of ["grep", "find", "ls"]) {
            expect(
              await hook({ toolName, input: {} }, { ...ctx, cwd: NodePath.join(home, name) }),
            ).toMatchObject({ block: true });
          }
        }
        for (const toolName of ["read", "write", "edit", "grep", "find", "ls"]) {
          for (const path of ["~/.env", "~/.env.local", "host-env", envTarget]) {
            expect(await hook({ toolName, input: { path } }, ctx)).toMatchObject({
              block: true,
            });
          }
        }
        const hostEnvUrl = NodeURL.pathToFileURL(NodePath.join(home, ".env")).href;
        expect(await hook({ toolName: "read", input: { file_path: hostEnvUrl } }, ctx)).toMatchObject({
          block: true,
        });
        for (const path of ["state-0/nested/new", "unresolved/new"]) {
          expect(await hook({ toolName: "write", input: { path } }, ctx)).toMatchObject({
            block: true,
          });
        }
        expect(await hook({ toolName: "write", input: { path: "new/normal" } }, ctx)).toBeUndefined();
        expect(await hook({ toolName: "read", input: { path: ".env" } }, ctx)).toBeUndefined();
        expect(await hook({ toolName: "grep", input: {} }, ctx)).toBeUndefined();

        const maskArgs = NodeVM.runInNewContext(
          NodeModule.stripTypeScriptTypes(PROTECTED_HOME_EXTENSION_SOURCE) +
            "\nbuildProtectedHomeMaskArgs()",
          {
            process: { env, platform: HostProcess.Platform.defaultValue() },
            NodeFS,
            NodeOS: { homedir: () => home },
            NodePath,
          },
        ) as string[];
        expect(maskArgs).toEqual([
          ...dirs.flatMap((name) => ["--perms", "0000", "--tmpfs", NodePath.join(home, name)]),
          ...[NodePath.join(home, ".env"), envTarget].flatMap((path) => ["--ro-bind", "/dev/null", path]),
        ]);
        expect(await NodeFSP.readFile(NodePath.join(home, ".env"), "utf8")).toBe("fixture");
        expect(await NodeFSP.readFile(NodePath.join(cwd, ".env"), "utf8")).toBe("workspace");
      } finally {
        await NodeFSP.rm(temporary, { recursive: true, force: true });
      }
    },
  );
});

describe("Pi Run context", () => {
  it("requests capacity in the authorized executor and cancels a waiting operation", async () => {
    const controller = new AbortController();
    const calls: string[] = [];
    const { handlers, bash } = await loadExtension(
      {
        [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
        [EXODUS_PI_RUNTIME_MODE_ENV]: "approval-required",
      },
      {
        mcp: true,
        context: () => new Response(null, { status: 204 }),
        resource: async ({ action }) => {
          calls.push(action);
          if (action === "reserve") controller.abort();
          return {
            status: action === "reserve" ? 202 : 200,
            epoch: "epoch",
            operationId: "operation",
          };
        },
      },
    );
    const hook = handlers.get("tool_call") as ToolCallHook;
    const event = { toolName: "bash", input: { command: "echo fixture" } };
    expect((await hook(event, { ui: { confirm: async () => false } }))?.block).toBe(true);
    expect(await hook(event, { ui: { confirm: async () => true } })).toBeUndefined();
    expect(calls).toEqual([]);
    await expect(bash!("echo fixture", "/fixture", { signal: controller.signal })).rejects.toThrow(
      "aborted",
    );
    expect(calls).toEqual(["reserve", "finish"]);
  });
  it("acknowledges after assembling authenticated context into the system prompt", async () => {
    const sections: Record<string, string> = {};
    const calls: string[] = [];
    const { handlers, commands } = await loadExtension(
      { [EXODUS_PI_REQUIRE_GUARD_ENV]: "1" },
      {
        mcp: true,
        context: (route, body) => {
          calls.push(route);
          if (route === "/mcp/execution-context") {
            return Response.json({ stablePrefix: "persona prefix", deliveryId: "delivery-id" });
          }
          assert.include(sections.exodus_orchestration, "persona prefix");
          assert.deepEqual(JSON.parse(body!), { deliveryId: "delivery-id" });
          return new Response(null, { status: 204 });
        },
      },
    );
    assert.isFalse(commands.has("t3-exodus-context"));
    const userBash = handlers.get("user_bash") as () => { result: { exitCode: number } };
    assert.equal(userBash().result.exitCode, 1);
    const hook = handlers.get("before_agent_start") as AgentStartHook;
    await hook(
      { systemPrompt: "base", systemPromptOptions: { sections } },
      {
        isProjectTrusted: () => true,
        ui: { notify: assert.fail },
      },
    );
    assert.deepEqual(calls, ["/mcp/execution-context", "/mcp/execution-context/ack"]);
  });

  it("throws on an unsuccessful fetch without acknowledging it", async () => {
    const calls: string[] = [];
    const { handlers } = await loadExtension(
      { [EXODUS_PI_REQUIRE_GUARD_ENV]: "1" },
      {
        mcp: true,
        context: (route) => {
          calls.push(route);
          return new Response(null, { status: 503 });
        },
      },
    );
    const hook = handlers.get("before_agent_start") as AgentStartHook;
    const sections = {};
    await expect(
      hook(
        { systemPrompt: "base", systemPromptOptions: { sections } },
        {
          isProjectTrusted: () => true,
          ui: { notify: assert.fail },
        },
      ),
    ).rejects.toThrow("Run context delivery failed");
    assert.deepEqual(calls, ["/mcp/execution-context"]);
    assert.deepEqual(sections, {});
  });
});

describe("Pi persona self-write permission", () => {
  it("blocks persona writes outside the ceiling before full-access", async () => {
    const { handlers } = await loadExtension({
      [EXODUS_PI_RUNTIME_MODE_ENV]: "full-access",
      [EXODUS_PI_TOOL_CEILING_ENV]: "[]",
    });
    const hook = handlers.get("tool_call") as ToolCallHook;
    for (const toolName of [
      "mcp__exodus__update_self_agreement",
      "mcp__exodus__update_self_habits",
    ]) {
      assert.deepInclude(
        await hook({ toolName, input: {} }, { ui: { confirm: async () => assert.fail() } }),
        { block: true, reason: toolName + " is outside the Pi tool ceiling." },
      );
    }
  });

  it("exempts only registered persona tools with canonical bridge provenance", async () => {
    const env = {
      [EXODUS_PI_MCP_EXTENSION_PATH_ENV]: "/fixture/bridge.ts",
      [EXODUS_PI_RUNTIME_MODE_ENV]: "approval-required",
      [EXODUS_PI_TOOL_CEILING_ENV]: JSON.stringify([
        "mcp__exodus__update_self_agreement",
        "mcp__exodus__update_self_habits",
        "bash",
      ]),
    };
    const tools = ["update_self_agreement", "update_self_habits"];
    const { handlers } = await loadExtension(env, { mcp: true, tools });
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
      await hook({ toolName: "mcp__exodus__update_self_agreement", input: {} }, ctx),
    );
    assert.isUndefined(await hook({ toolName: "mcp__exodus__update_self_habits", input: {} }, ctx));
    const denied = await hook({ toolName: "bash", input: {} }, ctx);
    assert.equal(denied?.block, true);
    const tool = { toolName: "mcp__exodus__update_self_agreement", input: {} };
    for (const options of [
      { mcp: true },
      { mcp: true, tools, installedPath: "/fixture/other.ts" },
    ]) {
      const other = (await loadExtension(env, options)).handlers.get("tool_call") as ToolCallHook;
      assert.equal((await other(tool, ctx))?.block, true);
    }
    assert.deepEqual(confirmations, [
      "Allow bash?",
      "Allow mcp__exodus__update_self_agreement?",
      "Allow mcp__exodus__update_self_agreement?",
    ]);
  });
});

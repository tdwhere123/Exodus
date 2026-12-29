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
import {
  createEditToolDefinition,
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  detectSupportedImageMimeTypeFromFile,
} from "@earendil-works/pi-coding-agent";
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
    systemPromptOptions?: {
      customPrompt?: string;
      forceSystemPrompt?: string;
      sections?: Record<string, string> | null;
    };
  },
  ctx: {
    isProjectTrusted?: () => boolean;
    ui: { notify: (message: string, severity: string) => void };
  },
) => Promise<{ systemPrompt: string } | undefined>;

type ToolCallHook = (
  event: { toolName: string; toolCallId?: string; input: object },
  ctx: { cwd?: string; ui: { confirm: (title: string, detail?: string) => Promise<boolean> } },
) => Promise<{ block: true; reason: string } | undefined>;

type BashExecutor = (
  command: string,
  cwd: string,
  options: { signal?: AbortSignal },
) => Promise<unknown>;

type NativeToolExecute = (id: string, params: object) => Promise<unknown>;

async function loadExtension(
  env: NodeJS.ProcessEnv = {},
  options: {
    projectAccess?: (operation: {
      id: string;
      path: string;
      tool: string;
      requestId?: string;
    }) => Promise<unknown>;
    platform?: NodeJS.Platform;
    argv?: ReadonlyArray<string>;
    mcp?: boolean;
    tools?: ReadonlyArray<string>;
    directTools?: ReadonlyArray<string>;
    toolMetadata?: Readonly<
      Record<
        string,
        {
          readonly description?: string;
          readonly annotations?: { readonly readOnlyHint?: boolean };
        }
      >
    >;
    listHeaders?: Array<Record<string, string>>;
    listTools?: (headers: Record<string, string>) => Response | undefined;
    installedPath?: string;
    callTool?: (name: string, args: object) => object;
    cwd?: string;
    home?: string;
    context?: (route: string, body: string | undefined) => Response;
    onEnableBridge?: (token: string) => void;
    onStderr?: (chunk: string) => void;
    onExit?: (code: number) => never;
    resource?: (
      request: { action: string; tool?: string; path?: string; cwd?: string },
      signal?: AbortSignal,
    ) => Promise<unknown>;
  } = {},
) {
  const active: string[] = [];
  const handlers = new Map<string, unknown>();
  const commands = new Map<string, CommandHandler>();
  let bash: BashExecutor | undefined;
  const registered: Array<{ name: string; sourceInfo: { path: string } }> = [];
  const nativeTools = new Map<string, NativeToolExecute>();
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
      platform: options.platform ?? HostProcess.Platform.defaultValue(),
      ...(options.argv === undefined ? {} : { argv: options.argv }),
      cwd: () => options.cwd ?? "/fixture",
      pid: process.pid,
      getBuiltinModule: process.getBuiltinModule,
      ...(options.onStderr === undefined ? {} : { stderr: { write: options.onStderr } }),
      ...(options.onExit === undefined ? {} : { exit: options.onExit }),
    },
    createEditToolDefinition,
    createFindToolDefinition,
    createGrepToolDefinition,
    createLsToolDefinition,
    createReadToolDefinition,
    createWriteToolDefinition,
    detectSupportedImageMimeTypeFromFile,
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
            enableBridge: (token: string) => options.onEnableBridge?.(token),
            resource: (
              request: { action: string; operation: { id: string; path: string; tool: string } },
              signal?: AbortSignal,
            ) =>
              request.action === "project"
                ? (options.projectAccess?.(request.operation) ?? {
                    status: 200,
                    root: options.cwd ?? "/fixture",
                  })
                : options.resource?.(request, signal),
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
      const request = JSON.parse(transport.body) as {
        id: number;
        method: string;
        params?: { name?: string; arguments?: object };
      };
      if (request.method === "tools/list") {
        options.listHeaders?.push(transport.headers);
        const override = options.listTools?.(transport.headers);
        if (override !== undefined) return override;
      }
      const listedTools =
        options.tools
          ?.filter(
            (name) =>
              options.directTools === undefined ||
              transport.headers["t3-tool-exposure"] !== "direct" ||
              options.directTools.includes(name),
          )
          .map((name) => {
            const meta = options.toolMetadata?.[name];
            return {
              name,
              ...(meta?.description === undefined ? {} : { description: meta.description }),
              ...(meta?.annotations === undefined ? {} : { annotations: meta.annotations }),
            };
          }) ?? [];
      const result =
        request.method === "tools/list"
          ? { tools: listedTools }
          : request.method === "tools/call"
            ? (options.callTool?.(request.params?.name ?? "", request.params?.arguments ?? {}) ??
              {})
            : {};
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }), {
        headers: {
          "content-type": "application/json",
          ...(request.method === "tools/list" && options.directTools !== undefined
            ? { "x-exodus-direct-tools": options.directTools.join(",") }
            : {}),
        },
      });
    },
    pi: {
      on: (name: string, handler: unknown) => handlers.set(name, handler),
      registerCommand: (name: string, options: { handler: CommandHandler }) =>
        commands.set(name, options.handler),
      registerMcpServer: () => undefined,
      registerTool: (tool: { name: string; execute?: NativeToolExecute }) => {
        const entry = {
          name: tool.name,
          sourceInfo: { path: options.installedPath ?? "/fixture/bridge.ts" },
        };
        const index = registered.findIndex((current) => current.name === tool.name);
        if (index === -1) registered.push(entry);
        else registered[index] = entry;
        if (tool.execute !== undefined) nativeTools.set(tool.name, tool.execute);
      },
      getActiveTools: () => active,
      setActiveTools: (names: string[]) => active.splice(0, active.length, ...names),
      getAllTools: () => registered,
    },
  });
  return { handlers, commands, bash, nativeTools, active };
}

// An affirmative Host response for this test's disposable project. Keep the
// local path checks active; this does not authorize any production operation.
const allowFixtureFilesystem = ({ action }: { action: string }) => {
  assert.equal(action, "filesystem");
  return Promise.resolve();
};

describe("protected Pi filesystem paths", () => {
  it("binds simultaneous file opens to the actual ordered inputs and rechecks before mutation", async () => {
    const temp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-file-intent-"));
    try {
      const cwd = await NodeFSP.realpath(temp);
      const editPath = NodePath.join(cwd, "edit.txt");
      await NodeFSP.writeFile(editPath, "before");
      const requests: Array<{
        tool?: string;
        path?: string;
        file?: {
          phase: string;
          resourceId: string;
          toolCallId: string;
          inputSha256: string;
        };
      }> = [];
      const { handlers, nativeTools } = await loadExtension(
        {
          [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
          [EXODUS_PI_RUNTIME_MODE_ENV]: "full-access",
        },
        {
          cwd,
          mcp: true,
          context: () => new Response(null, { status: 204 }),
          resource: async (request) => {
            requests.push(request);
          },
        },
      );
      const hook = handlers.get("tool_call") as ToolCallHook;
      await Promise.all(
        [
          {
            toolName: "write",
            toolCallId: "create",
            input: { path: "write.txt", content: "first\n" },
            value: "first\n",
          },
          {
            toolName: "edit",
            toolCallId: "patch",
            input: { path: "edit.txt", edits: [{ oldText: "before", newText: "after" }] },
            value: [["before", "after"]],
          },
        ].map(async ({ toolName, toolCallId, input, value }) => {
          expect(
            await hook({ toolName, toolCallId, input }, { cwd, ui: { confirm: async () => true } }),
          ).toBeUndefined();
          await nativeTools.get(toolName)!(toolCallId, input);
          const events = requests.filter((row) => row.tool === toolName);
          expect(events.map((row) => row.file?.phase)).toEqual(["preview", "open", "verify"]);
          for (const event of events) {
            expect(event.path).toBe(NodePath.join(cwd, input.path));
            expect(event.file?.toolCallId).toBe(toolCallId);
            expect(event.file?.inputSha256).toBe(
              NodeCrypto.createHash("sha256").update(JSON.stringify(value)).digest("hex"),
            );
          }
          expect(events[1]?.file?.resourceId).toBe(events[2]?.file?.resourceId);
        }),
      );
      expect(await NodeFSP.readFile(editPath, "utf8")).toBe("after");
      expect(await NodeFSP.readFile(NodePath.join(cwd, "write.txt"), "utf8")).toBe("first\n");
    } finally {
      await NodeFSP.rm(temp, { recursive: true, force: true });
    }
  });

  it.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
    "rechecks actual native write targets after hook approval and retains read access when locked",
    async () => {
      const temporary = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-location-lock-"));
      try {
        const root = await NodeFSP.realpath(temporary);
        const cwd = NodePath.join(root, "workspace");
        const locked = NodePath.join(cwd, "locked");
        const outside = NodePath.join(cwd, "outside");
        await NodeFSP.mkdir(locked, { recursive: true });
        await NodeFSP.mkdir(outside);
        await NodeFSP.writeFile(NodePath.join(outside, "note"), "original");
        const alias = NodePath.join(cwd, "alias");
        await NodeFSP.symlink(locked, alias);
        let activeLock = false;
        const { handlers, nativeTools, bash } = await loadExtension(
          {
            [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
            [EXODUS_PI_RUNTIME_MODE_ENV]: "full-access",
          },
          {
            cwd,
            mcp: true,
            context: () => new Response(null, { status: 204 }),
            resource: async ({ action, tool, path }) => {
              if (!activeLock) return;
              if (
                action !== "filesystem" ||
                (tool !== "write" && tool !== "edit") ||
                !path ||
                !(path === locked || path.startsWith(locked + NodePath.sep))
              ) {
                throw new Error("Location lock denied the effect.");
              }
            },
          },
        );
        const write = nativeTools.get("write")!;
        await write("unlocked", { path: "outside/unlocked", content: "allowed" });
        activeLock = true;
        await write("inside", { path: "locked/note", content: "scoped" });
        const hook = handlers.get("tool_call") as ToolCallHook;
        const input = { path: "alias/note", content: "overwritten" };
        expect(
          await hook(
            { toolName: "write", toolCallId: "test-write", input },
            {
              cwd,
              ui: { confirm: async () => true },
            },
          ),
        ).toBeUndefined();
        await NodeFSP.unlink(alias);
        await NodeFSP.symlink(outside, alias);
        await expect(write("retargeted", input)).rejects.toThrow("Location lock denied");
        await expect(
          write("mkdir-denied", {
            path: "outside/new-directory/note",
            content: "blocked",
          }),
        ).rejects.toThrow("Location lock denied");
        await expect(
          nativeTools.get("edit")!("edit-denied", {
            path: "outside/note",
            edits: [{ oldText: "original", newText: "overwritten" }],
          }),
        ).rejects.toThrow("Location lock denied");
        expect(await NodeFSP.readFile(NodePath.join(outside, "note"), "utf8")).toBe("original");
        expect(NodeFS.existsSync(NodePath.join(outside, "new-directory"))).toBe(false);
        expect(
          await nativeTools.get("read")!("read-outside", { path: "outside/note" }),
        ).toMatchObject({ content: [{ type: "text", text: "original" }] });
        expect(
          await hook(
            { toolName: "custom-tool", input: {} },
            {
              cwd,
              ui: { confirm: async () => true },
            },
          ),
        ).toMatchObject({ block: true });
        // Denial happens at reserve, before a bootstrap or command process can spawn.
        await expect(bash!("touch outside/command-output", locked, {})).rejects.toThrow(
          "Location lock denied",
        );
        expect(NodeFS.existsSync(NodePath.join(outside, "command-output"))).toBe(false);
      } finally {
        await NodeFSP.rm(temporary, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "blocks approval and native file operations after an alias is retargeted into protected home",
    async () => {
      const temporary = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-tool-retarget-"));
      try {
        const root = await NodeFSP.realpath(temporary);
        const home = NodePath.join(root, "home");
        const cwd = NodePath.join(root, "workspace");
        const protectedDirectory = NodePath.join(home, ".t3");
        const benignDirectory = NodePath.join(cwd, "docs");
        await NodeFSP.mkdir(protectedDirectory, { recursive: true });
        await NodeFSP.mkdir(cwd);
        const protectedEntry = NodePath.join(protectedDirectory, "note");
        const envPath = NodePath.join(home, ".env");
        const benignEntry = NodePath.join(benignDirectory, "note");
        await NodeFSP.writeFile(protectedEntry, "decoy");
        await NodeFSP.writeFile(envPath, "decoy");

        const { handlers, nativeTools } = await loadExtension(
          {
            HOME: home,
            [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
            [EXODUS_PI_RUNTIME_MODE_ENV]: "approval-required",
          },
          {
            home,
            cwd,
            mcp: true,
            context: () => new Response(null, { status: 204 }),
            resource: allowFixtureFilesystem,
          },
        );
        const hook = handlers.get("tool_call") as ToolCallHook;
        const write = nativeTools.get("write")!;
        const read = nativeTools.get("read")!;
        const edit = nativeTools.get("edit")!;
        await write("safe-write", { path: "docs/note", content: "original" });
        await edit("safe-edit", {
          path: "docs/note",
          edits: [{ oldText: "original", newText: "edited" }],
        });
        expect(await read("safe-read", { path: "docs/note" })).toMatchObject({
          content: [{ type: "text", text: "edited" }],
        });

        for (const { safe, protectedPath, path } of [
          { safe: benignDirectory, protectedPath: protectedDirectory, path: "alias/note" },
          { safe: benignEntry, protectedPath: envPath, path: "alias" },
        ]) {
          const alias = NodePath.join(cwd, "alias");
          await NodeFSP.symlink(safe, alias);
          const input = { path, content: "overwritten" };
          let confirmed = false;
          expect(
            await hook(
              { toolName: "write", toolCallId: "test-write", input },
              {
                ui: {
                  confirm: async () => {
                    confirmed = true;
                    await NodeFSP.unlink(alias);
                    await NodeFSP.symlink(protectedPath, alias);
                    return true;
                  },
                },
              },
            ),
          ).toMatchObject({ block: true, reason: expect.stringContaining("Protected host paths") });
          expect(confirmed).toBe(true);
          await expect(read("blocked-read", { path })).rejects.toThrow("Protected host paths");
          await expect(write("blocked-write", input)).rejects.toThrow("Protected host paths");
          await expect(
            edit("blocked-edit", {
              path,
              edits: [{ oldText: "decoy", newText: "overwritten" }],
            }),
          ).rejects.toThrow("Protected host paths");
          await NodeFSP.unlink(alias);
        }
        expect(await NodeFSP.readFile(protectedEntry, "utf8")).toBe("decoy");
        expect(await NodeFSP.readFile(envPath, "utf8")).toBe("decoy");
      } finally {
        await NodeFSP.rm(temporary, { recursive: true, force: true });
      }
    },
  );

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
          resource: allowFixtureFilesystem,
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
        expect(
          await hook({ toolName: "read", input: { file_path: hostEnvUrl } }, ctx),
        ).toMatchObject({
          block: true,
        });
        for (const path of ["state-0/nested/new", "unresolved/new"]) {
          expect(await hook({ toolName: "write", input: { path } }, ctx)).toMatchObject({
            block: true,
          });
        }
        expect(
          await hook(
            { toolName: "write", toolCallId: "create", input: { path: "new/normal" } },
            ctx,
          ),
        ).toBeUndefined();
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
          ...[NodePath.join(home, ".env"), envTarget].flatMap((path) => [
            "--ro-bind",
            "/dev/null",
            path,
          ]),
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
    const event = { toolName: "bash", toolCallId: "shell", input: { command: "echo fixture" } };
    expect((await hook(event, { ui: { confirm: async () => false } }))?.block).toBe(true);
    expect(await hook(event, { ui: { confirm: async () => true } })).toBeUndefined();
    expect(calls).toEqual([]);
    await expect(bash!("echo fixture", "/fixture", { signal: controller.signal })).rejects.toThrow(
      "aborted",
    );
    expect(calls).toEqual(["reserve", "finish"]);
  });
  it("replaces Pi default coding preamble with authenticated Exodus context and acknowledges after assembly", async () => {
    const sections: Record<string, string> = {};
    const systemPromptOptions: {
      customPrompt?: string;
      sections: Record<string, string>;
    } = { sections };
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
          assert.equal(systemPromptOptions.customPrompt, "persona prefix");
          assert.isUndefined(sections.exodus_orchestration);
          assert.deepEqual(JSON.parse(body!), { deliveryId: "delivery-id" });
          return new Response(null, { status: 204 });
        },
      },
    );
    assert.isFalse(commands.has("t3-exodus-context"));
    const userBash = handlers.get("user_bash") as () => { result: { exitCode: number } };
    assert.equal(userBash().result.exitCode, 1);
    const hook = handlers.get("before_agent_start") as AgentStartHook;
    const result = await hook(
      { systemPrompt: "base", systemPromptOptions },
      {
        isProjectTrusted: () => true,
        ui: { notify: assert.fail },
      },
    );
    assert.isUndefined(result);
    assert.equal(systemPromptOptions.customPrompt, "persona prefix");
    assert.notInclude(systemPromptOptions.customPrompt ?? "", "orchestrator_capabilities");
    assert.notInclude(systemPromptOptions.customPrompt ?? "", "pull_request_linking");
    assert.deepEqual(calls, ["/mcp/execution-context", "/mcp/execution-context/ack"]);

    // When an explicit customPrompt is already set, preserve it and attach Exodus context separately.
    const explicitOptions: { customPrompt?: string; sections: Record<string, string> } = {
      customPrompt: "user custom prompt",
      sections: {},
    };
    await hook(
      { systemPrompt: "base", systemPromptOptions: explicitOptions },
      {
        isProjectTrusted: () => true,
        ui: { notify: assert.fail },
      },
    );
    assert.equal(explicitOptions.customPrompt, "user custom prompt");
    assert.equal(explicitOptions.sections.exodus_context, "persona prefix");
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
    const systemPromptOptions: { customPrompt?: string; sections: Record<string, string> } = {
      sections: {},
    };
    await expect(
      hook(
        { systemPrompt: "base", systemPromptOptions },
        {
          isProjectTrusted: () => true,
          ui: { notify: assert.fail },
        },
      ),
    ).rejects.toThrow("Run context delivery failed");
    assert.deepEqual(calls, ["/mcp/execution-context"]);
    assert.isUndefined(systemPromptOptions.customPrompt);
    assert.deepEqual(systemPromptOptions.sections, {});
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

describe("Pi structured-view results", () => {
  it("passes compact Host receipts and diagnostics through to the model and scripts", async () => {
    const receipt = {
      viewId: "v",
      status: "active",
      sourceVersion: 1,
      summary: "1 component ready",
    };
    const success = {
      isError: false,
      content: [{ type: "text", text: JSON.stringify(receipt) }],
      structuredContent: receipt,
    };
    let raw: object = success;
    const session = await loadExtension(
      {},
      { mcp: true, tools: ["exodus_ui"], callTool: () => raw },
    );
    const run = session.nativeTools.get("mcp__exodus__exodus_ui")!;
    const args = { nodes: [["text", { id: "t", text: "Hello" }]] };
    for (const result of [
      success,
      { ...success, content: [] },
      { ...success, isError: true, content: [{ type: "text", text: "Invalid view" }] },
      {
        ...success,
        content: [...success.content, { type: "image", data: "AA==", mimeType: "image/png" }],
      },
    ]) {
      raw = result;
      expect(await run("call", args)).toMatchObject({
        content: result.content.length === 0 ? success.content : result.content,
        structuredContent: result,
      });
    }
  });
});

describe("protected native desktop business tools", () => {
  const directBusinessTools = ["exodus_history_search", "exodus_hosts_list"] as const;
  const deferredBusinessTools = [
    "exodus_environment_read",
    "exodus_matters",
    "exodus_ui",
  ] as const;
  const localTools = ["read", "write", "edit", "ls", "grep", "find", "bash"] as const;
  const toolMetadata = {
    exodus_history_search: {
      description: "Search visible conversation history.",
      annotations: { readOnlyHint: true },
    },
    exodus_hosts_list: {
      description: "List available execution hosts.",
      annotations: { readOnlyHint: true },
    },
    exodus_environment_read: {
      description: "Read current environment details.",
      annotations: { readOnlyHint: true },
    },
    exodus_matters: {
      description: "Inspect and update shared matters.",
      annotations: { readOnlyHint: true },
    },
    exodus_ui: {
      description: "Render structured UI cards.",
    },
  };

  it.each(["win32", "darwin"] as const)(
    "reconciles trusted business tools, preserves structured errors, and re-intersects branch recovery on %s",
    async (platform) => {
      const uiTool = "mcp__exodus__exodus_ui";
      const mattersTool = "mcp__exodus__exodus_matters";
      const historyTool = "mcp__exodus__exodus_history_search";
      const hostsTool = "mcp__exodus__exodus_hosts_list";
      const env = {
        [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
        [EXODUS_PI_MCP_EXTENSION_PATH_ENV]: "/fixture/bridge.ts",
        [EXODUS_PI_RUNTIME_MODE_ENV]: "full-access",
        [EXODUS_PI_TOOL_CEILING_ENV]: JSON.stringify([
          "tool_search",
          historyTool,
          hostsTool,
          mattersTool,
          uiTool,
        ]),
      };
      const calls: { name: string; args: object }[] = [];
      let revoked = false;
      const options = {
        platform,
        mcp: true,
        tools: [...directBusinessTools, ...deferredBusinessTools, "delegate_task"],
        directTools: directBusinessTools,
        toolMetadata,
        context: () => new Response(null, { status: 204 }),
        callTool(name: string, args: object) {
          calls.push({ name, args });
          return revoked
            ? { isError: true, content: [{ type: "text", text: "Run no longer authorized" }] }
            : {
                content: [{ type: "text", text: "Card ready" }],
                structuredContent: { kind: "comparison" },
                _meta: { fixture: "not script-facing" },
              };
        },
      };
      const priorBranch = [
        {
          type: "message",
          message: {
            role: "assistant",
            content: [
              { type: "toolCall", name: uiTool },
              { type: "toolCall", name: mattersTool },
              { type: "toolCall", name: "mcp__exodus__delegate_task" },
              { type: "toolCall", name: "read" },
            ],
          },
        },
      ];
      const session = await loadExtension(env, options);
      const reconcile = async (
        s: typeof session,
        event: string,
        branch: ReadonlyArray<unknown> = [],
      ) => {
        s.active.splice(
          0,
          s.active.length,
          "read",
          "bash",
          "exodus_ui",
          uiTool,
          mattersTool,
          "mcp__exodus__delegate_task",
          "mcp__exodus__exodus_environment_read",
        );
        const hook = s.handlers.get(event) as (e: object, c: object) => Promise<void> | void;
        await hook(
          {},
          {
            model: {},
            ui: { notify: assert.fail },
            ...(branch.length > 0 ? { sessionManager: { getBranch: () => branch } } : {}),
          },
        );
      };

      await reconcile(session, "session_start");
      assert.sameMembers(session.active, ["tool_search", historyTool, hostsTool]);

      const search = session.nativeTools.get("tool_search");
      assert.isDefined(search);
      const found = (await search!("find-ui", { query: "exodus_ui" })) as {
        readonly details?: { readonly tools?: ReadonlyArray<string> };
      };
      assert.deepEqual(found.details?.tools, [uiTool]);
      assert.include(session.active, uiTool);

      for (const event of ["model_select", "session_tree"]) {
        await reconcile(session, event, priorBranch);
        assert.sameMembers(session.active, [
          "tool_search",
          historyTool,
          hostsTool,
          uiTool,
          mattersTool,
        ]);
      }

      const run = session.nativeTools.get(uiTool)!;
      const args = { view: "fixture-card" };
      expect(await run("first", args)).toMatchObject({
        content: [{ type: "text", text: "Card ready" }],
        structuredContent: { structuredContent: { kind: "comparison" } },
      });
      revoked = true;
      const denied = await run("second", args);
      expect(denied).toMatchObject({
        isError: true,
        content: [{ type: "text", text: "Run no longer authorized" }],
      });
      assert.deepEqual(calls, [
        { name: "exodus_ui", args },
        { name: "exodus_ui", args },
      ]);

      const other = await loadExtension(env, { ...options, installedPath: "/fixture/unrelated.ts" });
      await reconcile(other, "session_start", priorBranch);
      assert.deepEqual(other.active, []);
      await expect(other.nativeTools.get(uiTool)!("wrong-registration", args)).rejects.toThrow();
      const otherHook = other.handlers.get("tool_call") as ToolCallHook;
      const noPrompt = {
        ui: { confirm: async () => assert.fail("untrusted tools must be rejected") },
      };
      for (const toolName of ["tool_search", historyTool, uiTool]) {
        assert.isTrue((await otherHook({ toolName, input: {} }, noPrompt))?.block);
      }

      const narrowedRun = await loadExtension(
        {
          ...env,
          [EXODUS_PI_TOOL_CEILING_ENV]: JSON.stringify(["tool_search", historyTool, uiTool]),
        },
        options,
      );
      await reconcile(narrowedRun, "session_tree", priorBranch);
      assert.sameMembers(narrowedRun.active, ["tool_search", historyTool, uiTool]);
      assert.isFalse(narrowedRun.nativeTools.has(mattersTool));
      assert.isFalse(narrowedRun.nativeTools.has(hostsTool));

      const emptyRun = await loadExtension(
        { ...env, [EXODUS_PI_TOOL_CEILING_ENV]: "[]" },
        options,
      );
      await reconcile(emptyRun, "session_tree", priorBranch);
      assert.deepEqual(emptyRun.active, []);
      assert.isFalse(emptyRun.nativeTools.has(uiTool));
      assert.isFalse(emptyRun.nativeTools.has("tool_search"));
      assert.lengthOf(calls, 2);
    },
  );

  it.each(["win32", "darwin"] as const)(
    "enforces tool approval, trusted source, search-off, and local execution denial on %s",
    async (platform) => {
      const historyTool = "mcp__exodus__exodus_history_search";
      const hostsTool = "mcp__exodus__exodus_hosts_list";
      const uiTool = "mcp__exodus__exodus_ui";
      const env = {
        [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
        [EXODUS_PI_MCP_EXTENSION_PATH_ENV]: "/fixture/bridge.ts",
        [EXODUS_PI_RUNTIME_MODE_ENV]: "full-access",
        [EXODUS_PI_TOOL_CEILING_ENV]: JSON.stringify([
          "tool_search",
          historyTool,
          hostsTool,
          uiTool,
          ...localTools,
        ]),
      };
      const options = {
        platform,
        mcp: true,
        tools: [...directBusinessTools, ...deferredBusinessTools, "delegate_task"],
        directTools: directBusinessTools,
        toolMetadata,
        context: () => new Response(null, { status: 204 }),
      };

      const fullAccess = await loadExtension(env, options);
      await (
        fullAccess.handlers.get("session_start") as (
          e: object,
          c: { model: object; ui: { notify: typeof assert.fail } },
        ) => Promise<void>
      )({}, { model: {}, ui: { notify: assert.fail } });
      assert.isUndefined(fullAccess.bash);
      for (const localTool of localTools) {
        assert.isFalse(fullAccess.nativeTools.has(localTool));
      }
      assert.sameMembers(
        [...fullAccess.nativeTools.keys()],
        ["tool_search", historyTool, hostsTool, uiTool],
      );
      const fullHook = fullAccess.handlers.get("tool_call") as ToolCallHook;
      const noPrompt = {
        ui: { confirm: async () => assert.fail("unsupported or trusted tools must not prompt") },
      };
      for (const allowedName of ["tool_search", historyTool, hostsTool]) {
        assert.isUndefined(await fullHook({ toolName: allowedName, input: {} }, noPrompt));
      }
      assert.notInclude(fullAccess.active, uiTool);
      assert.isTrue((await fullHook({ toolName: uiTool, input: {} }, noPrompt))?.block);
      const fullFound = (await fullAccess.nativeTools.get("tool_search")!("find-ui", {
        query: "exodus_ui",
      })) as { readonly details?: { readonly tools?: ReadonlyArray<string> } };
      assert.deepEqual(fullFound.details?.tools, [uiTool]);
      assert.include(fullAccess.active, uiTool);
      assert.isUndefined(await fullHook({ toolName: uiTool, input: {} }, noPrompt));
      for (const blockedName of [
        ...localTools,
        "mcp__exodus__delegate_task",
        "mcp__exodus__exodus_environment_read",
        "mcp__exodus__exodus_matters",
        "exodus_ui",
        "unknown",
      ]) {
        assert.isTrue((await fullHook({ toolName: blockedName, input: {} }, noPrompt))?.block);
      }

      const untrusted = await loadExtension(env, {
        ...options,
        installedPath: "/different/extension.ts",
      });
      await (
        untrusted.handlers.get("session_start") as (
          e: object,
          c: { model: object; ui: { notify: typeof assert.fail } },
        ) => Promise<void>
      )({}, { model: {}, ui: { notify: assert.fail } });
      const untrustedHook = untrusted.handlers.get("tool_call") as ToolCallHook;
      for (const toolName of ["tool_search", historyTool, uiTool]) {
        assert.isTrue((await untrustedHook({ toolName, input: {} }, noPrompt))?.block);
      }

      const approvalRequired = await loadExtension(
        { ...env, [EXODUS_PI_RUNTIME_MODE_ENV]: "approval-required" },
        options,
      );
      await (
        approvalRequired.handlers.get("session_start") as (
          e: object,
          c: { model: object; ui: { notify: typeof assert.fail } },
        ) => Promise<void>
      )({}, { model: {}, ui: { notify: assert.fail } });
      const approvalHook = approvalRequired.handlers.get("tool_call") as ToolCallHook;
      const confirmations: string[] = [];
      const approvalCtx = {
        ui: {
          confirm: async (title: string) => {
            confirmations.push(title);
            return false;
          },
        },
      };
      assert.isUndefined(await approvalHook({ toolName: "tool_search", input: {} }, approvalCtx));
      assert.isUndefined(await approvalHook({ toolName: historyTool, input: {} }, approvalCtx));
      assert.notInclude(approvalRequired.active, uiTool);
      assert.isTrue((await approvalHook({ toolName: uiTool, input: {} }, approvalCtx))?.block);
      assert.deepEqual(confirmations, []);
      const approvalFound = (await approvalRequired.nativeTools.get("tool_search")!("find-ui", {
        query: "exodus_ui",
      })) as { readonly details?: { readonly tools?: ReadonlyArray<string> } };
      assert.deepEqual(approvalFound.details?.tools, [uiTool]);
      assert.include(approvalRequired.active, uiTool);
      assert.isTrue((await approvalHook({ toolName: uiTool, input: {} }, approvalCtx))?.block);
      for (const blockedName of ["bash", "read", "write", "mcp__exodus__delegate_task"]) {
        assert.isTrue(
          (await approvalHook({ toolName: blockedName, input: {} }, approvalCtx))?.block,
        );
      }
      assert.deepEqual(confirmations, [`Allow ${uiTool}?`]);

      const listHeaders: Array<Record<string, string>> = [];
      const searchOff = await loadExtension(
        {
          ...env,
          [EXODUS_PI_TOOL_CEILING_ENV]: JSON.stringify([historyTool, hostsTool, uiTool]),
        },
        { ...options, listHeaders },
      );
      await (
        searchOff.handlers.get("session_start") as (
          e: object,
          c: { model: object; ui: { notify: typeof assert.fail } },
        ) => Promise<void>
      )({}, { model: {}, ui: { notify: assert.fail } });
      assert.equal(listHeaders[0]?.["t3-tool-exposure"], "direct");
      assert.isFalse(searchOff.nativeTools.has("tool_search"));
      assert.sameMembers(searchOff.active, [historyTool, hostsTool]);
      const searchOffHook = searchOff.handlers.get("tool_call") as ToolCallHook;
      assert.isUndefined(await searchOffHook({ toolName: historyTool, input: {} }, noPrompt));
      assert.isTrue((await searchOffHook({ toolName: "tool_search", input: {} }, noPrompt))?.block);
      assert.isTrue((await searchOffHook({ toolName: uiTool, input: {} }, noPrompt))?.block);
    },
  );
});

describe("cross-platform protected business tool admission", () => {
  const directBusinessTools = ["exodus_history_search", "exodus_hosts_list"] as const;
  const deferredBusinessTools = [
    "exodus_environment_read",
    "exodus_matters",
    "exodus_ui",
  ] as const;
  const localTools = ["read", "write", "edit", "ls", "grep", "find", "bash"] as const;

  it.each(["linux", "win32", "darwin"] as const)(
    "admits frozen business tools and tool_search on %s while keeping local file and shell tools disabled on Windows and macOS",
    async (platform) => {
      const calls: Array<{ name: string; args: object }> = [];
      const env = {
        [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
        [EXODUS_PI_MCP_EXTENSION_PATH_ENV]: "/fixture/bridge.ts",
        [EXODUS_PI_RUNTIME_MODE_ENV]: "full-access",
        [EXODUS_PI_TOOL_CEILING_ENV]: JSON.stringify([
          "tool_search",
          ...directBusinessTools.map((name) => `mcp__exodus__${name}`),
          ...deferredBusinessTools.map((name) => `mcp__exodus__${name}`),
          ...localTools,
        ]),
      };
      const session = await loadExtension(env, {
        platform,
        mcp: true,
        tools: [...directBusinessTools, ...deferredBusinessTools, "delegate_task"],
        directTools: directBusinessTools,
        toolMetadata: {
          exodus_history_search: {
            description: "Search visible conversation history.",
            annotations: { readOnlyHint: true },
          },
          exodus_hosts_list: {
            description: "List available execution hosts.",
            annotations: { readOnlyHint: true },
          },
          exodus_environment_read: {
            description: "Read current environment details.",
            annotations: { readOnlyHint: true },
          },
          exodus_matters: {
            description: "Inspect and update shared matters.",
            annotations: { readOnlyHint: true },
          },
          exodus_ui: {
            description: "Render structured UI cards.",
          },
        },
        context: () => new Response(null, { status: 204 }),
        callTool(name, args) {
          calls.push({ name, args });
          return { content: [{ type: "text", text: `ok:${name}` }] };
        },
      });

      const sessionStart = session.handlers.get("session_start") as (
        event: object,
        ctx: { model: object; ui: { notify: typeof assert.fail } },
      ) => Promise<void>;
      await sessionStart({}, { model: {}, ui: { notify: assert.fail } });

      assert.sameMembers(session.active, [
        "tool_search",
        "mcp__exodus__exodus_history_search",
        "mcp__exodus__exodus_hosts_list",
      ]);

      const search = session.nativeTools.get("tool_search");
      assert.isDefined(search);
      const found = (await search!("search-matters", { query: "exodus_matters" })) as {
        readonly details?: { readonly tools?: ReadonlyArray<string> };
      };
      assert.deepEqual(found.details?.tools, ["mcp__exodus__exodus_matters"]);
      assert.include(session.active, "mcp__exodus__exodus_matters");

      const hook = session.handlers.get("tool_call") as ToolCallHook;
      const ctx = {
        ui: {
          confirm: async () => assert.fail("admitted or blocked tools must not prompt here"),
        },
      };

      assert.isUndefined(
        await hook({ toolName: "tool_search", input: { query: "exodus_matters" } }, ctx),
      );
      assert.isUndefined(
        await hook(
          { toolName: "mcp__exodus__exodus_history_search", input: { query: "test" } },
          ctx,
        ),
      );
      assert.isUndefined(await hook({ toolName: "mcp__exodus__exodus_matters", input: {} }, ctx));
      assert.isTrue(
        (await hook({ toolName: "mcp__exodus__delegate_task", input: {} }, ctx))?.block,
      );
      assert.isFalse(session.nativeTools.has("mcp__exodus__delegate_task"));

      expect(
        await session.nativeTools.get("mcp__exodus__exodus_history_search")!("call-history", {
          query: "test",
        }),
      ).toMatchObject({ content: [{ type: "text", text: "ok:exodus_history_search" }] });
      expect(
        await session.nativeTools.get("mcp__exodus__exodus_matters")!("call-matters", {
          snapshotId: null,
        }),
      ).toMatchObject({ content: [{ type: "text", text: "ok:exodus_matters" }] });
      assert.deepEqual(calls, [
        { name: "exodus_history_search", args: { query: "test" } },
        { name: "exodus_matters", args: { snapshotId: null } },
      ]);

      if (platform === "linux") {
        assert.isDefined(session.bash);
        for (const localTool of localTools) {
          assert.isTrue(session.nativeTools.has(localTool));
        }
      } else {
        assert.isUndefined(session.bash);
        for (const localTool of localTools) {
          assert.isFalse(session.nativeTools.has(localTool));
          assert.isTrue((await hook({ toolName: localTool, input: {} }, ctx))?.block);
        }
      }
    },
  );

  it.each(["linux", "win32", "darwin"] as const)(
    "keeps an empty tool ceiling closed on %s without registering or allowing any tool",
    async (platform) => {
      const session = await loadExtension(
        {
          [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
          [EXODUS_PI_MCP_EXTENSION_PATH_ENV]: "/fixture/bridge.ts",
          [EXODUS_PI_RUNTIME_MODE_ENV]: "full-access",
          [EXODUS_PI_TOOL_CEILING_ENV]: "[]",
        },
        {
          platform,
          mcp: true,
          tools: [...directBusinessTools, ...deferredBusinessTools],
          directTools: directBusinessTools,
          context: () => new Response(null, { status: 204 }),
        },
      );
      const sessionStart = session.handlers.get("session_start") as (
        event: object,
        ctx: { model: object; ui: { notify: typeof assert.fail } },
      ) => Promise<void>;
      await sessionStart({}, { model: {}, ui: { notify: assert.fail } });

      assert.deepEqual(session.active, []);
      assert.isUndefined(session.bash);
      assert.isFalse(session.nativeTools.has("tool_search"));
      assert.isFalse(session.nativeTools.has("mcp__exodus__exodus_history_search"));
      assert.isFalse(session.nativeTools.has("mcp__exodus__exodus_ui"));

      const hook = session.handlers.get("tool_call") as ToolCallHook;
      const ctx = { ui: { confirm: async () => assert.fail("empty ceiling must not prompt") } };
      for (const toolName of [
        "tool_search",
        "mcp__exodus__exodus_history_search",
        "mcp__exodus__exodus_ui",
        "read",
        "bash",
      ]) {
        assert.isTrue((await hook({ toolName, input: {} }, ctx))?.block);
      }
    },
  );

  it.each(["linux", "win32", "darwin"] as const)(
    "re-intersects resumed branch tools and honors search-off under guarded %s execution",
    async (platform) => {
      for (const searchEnabled of [true, false]) {
        const listHeaders: Array<Record<string, string>> = [];
        const session = await loadExtension(
          {
            [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
            [EXODUS_PI_MCP_EXTENSION_PATH_ENV]: "/fixture/bridge.ts",
            [EXODUS_PI_RUNTIME_MODE_ENV]: "full-access",
            [EXODUS_PI_TOOL_CEILING_ENV]: JSON.stringify([
              ...(searchEnabled ? ["tool_search"] : []),
              "mcp__exodus__exodus_history_search",
              "mcp__exodus__exodus_hosts_list",
              "mcp__exodus__exodus_environment_read",
              "mcp__exodus__exodus_ui",
              "read",
              "bash",
            ]),
          },
          {
            platform,
            mcp: true,
            tools: [...directBusinessTools, ...deferredBusinessTools],
            directTools: directBusinessTools,
            toolMetadata: {
              exodus_history_search: {
                description: "Search visible conversation history.",
                annotations: { readOnlyHint: true },
              },
              exodus_hosts_list: {
                description: "List available execution hosts.",
                annotations: { readOnlyHint: true },
              },
              exodus_environment_read: {
                description: "Read current environment details.",
                annotations: { readOnlyHint: true },
              },
              exodus_matters: {
                description: "Inspect and update shared matters.",
                annotations: { readOnlyHint: true },
              },
              exodus_ui: {
                description: "Render structured UI cards.",
              },
            },
            listHeaders,
            context: () => new Response(null, { status: 204 }),
          },
        );
        session.active.splice(
          0,
          session.active.length,
          "read",
          "bash",
          "mcp__exodus__exodus_history_search",
          "mcp__exodus__exodus_matters",
          "mcp__exodus__exodus_ui",
        );

        const sessionStart = session.handlers.get("session_start") as (
          event: object,
          ctx: {
            model: object;
            ui: { notify: typeof assert.fail };
            sessionManager: { getBranch: () => ReadonlyArray<unknown> };
          },
        ) => Promise<void>;
        await sessionStart(
          {},
          {
            model: { api: "anthropic-messages" },
            ui: { notify: assert.fail },
            sessionManager: {
              getBranch: () => [
                {
                  type: "message",
                  message: {
                    role: "assistant",
                    content: [
                      { type: "toolCall", name: "mcp__exodus__exodus_ui" },
                      { type: "toolCall", name: "mcp__exodus__exodus_matters" },
                      { type: "toolCall", name: "bash" },
                    ],
                  },
                },
              ],
            },
          },
        );

        assert.equal(listHeaders[0]?.["t3-tool-exposure"], searchEnabled ? "catalog" : "direct");
        const expectedBase = [
          ...(platform === "linux" ? ["read", "bash"] : []),
          ...(searchEnabled ? ["tool_search"] : []),
          "mcp__exodus__exodus_history_search",
          "mcp__exodus__exodus_hosts_list",
          ...(searchEnabled ? ["mcp__exodus__exodus_ui"] : []),
        ];
        assert.sameMembers(session.active, expectedBase);
        assert.notInclude(session.active, "mcp__exodus__exodus_matters");
        assert.notInclude(session.active, "mcp__exodus__exodus_environment_read");
        if (platform !== "linux") {
          assert.isUndefined(session.bash);
          assert.isFalse(session.nativeTools.has("read"));
          assert.isFalse(session.nativeTools.has("bash"));
        }

        const bridgeSearch = session.nativeTools.get("tool_search");
        if (searchEnabled) {
          assert.isDefined(bridgeSearch);
          const foundEnv = (await bridgeSearch!("find-env", {
            query: "exodus_environment_read",
          })) as { readonly details?: { readonly tools?: ReadonlyArray<string> } };
          assert.deepEqual(foundEnv.details?.tools, ["mcp__exodus__exodus_environment_read"]);
          assert.include(session.active, "mcp__exodus__exodus_environment_read");

          const revoked = (await bridgeSearch!("find-revoked", {
            query: "exodus_matters",
          })) as { readonly details?: { readonly tools?: ReadonlyArray<string> } };
          assert.deepEqual(revoked.details?.tools, []);
          assert.notInclude(session.active, "mcp__exodus__exodus_matters");
        } else {
          assert.isUndefined(bridgeSearch);
          const hook = session.handlers.get("tool_call") as ToolCallHook;
          const ctx = {
            ui: { confirm: async () => assert.fail("search-off checks must not prompt") },
          };
          assert.isUndefined(
            await hook({ toolName: "mcp__exodus__exodus_history_search", input: {} }, ctx),
          );
          for (const blocked of [
            "tool_search",
            "mcp__exodus__exodus_ui",
            "mcp__exodus__exodus_matters",
          ]) {
            assert.isTrue((await hook({ toolName: blocked, input: {} }, ctx))?.block);
          }
        }
      }
    },
  );

  it.each(["linux", "win32", "darwin"] as const)(
    "distinguishes a valid empty catalog from a failed catalog load on %s",
    async (platform) => {
      const historyTool = "mcp__exodus__exodus_history_search";
      const uiTool = "mcp__exodus__exodus_ui";
      let enabledBridges = 0;
      const validEmpty = await loadExtension(
        {
          [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
          [EXODUS_PI_MCP_EXTENSION_PATH_ENV]: "/fixture/bridge.ts",
          [EXODUS_PI_RUNTIME_MODE_ENV]: "full-access",
          [EXODUS_PI_TOOL_CEILING_ENV]: JSON.stringify(["tool_search", historyTool]),
        },
        {
          platform,
          mcp: true,
          tools: [],
          directTools: [],
          context: () => new Response(null, { status: 204 }),
          onEnableBridge: () => {
            enabledBridges += 1;
          },
          onExit: (code) => {
            throw new Error(`unexpected exit ${code}`);
          },
        },
      );
      assert.equal(enabledBridges, 1);
      validEmpty.active.push(historyTool);
      const validEmptyStart = validEmpty.handlers.get("session_start") as (
        event: object,
        ctx: { model: object; ui: { notify: typeof assert.fail } },
      ) => Promise<void>;
      await validEmptyStart({}, { model: {}, ui: { notify: assert.fail } });
      assert.deepEqual(validEmpty.active, ["tool_search"]);
      assert.isFalse(validEmpty.nativeTools.has(historyTool));
      const emptySearch = (await validEmpty.nativeTools.get("tool_search")!("search-empty", {
        query: "exodus_history_search",
      })) as {
        readonly content: ReadonlyArray<{ readonly text?: string }>;
        readonly details?: { readonly tools?: ReadonlyArray<string> };
      };
      assert.deepEqual(emptySearch.details?.tools, []);
      assert.equal(emptySearch.content[0]?.text, "No matching tools found");

      const stderr: string[] = [];
      let failedBridgeEnabled = false;
      await expect(
        loadExtension(
          {
            [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
            [EXODUS_PI_MCP_EXTENSION_PATH_ENV]: "/fixture/bridge.ts",
            [EXODUS_PI_TOOL_CEILING_ENV]: JSON.stringify(["tool_search", historyTool]),
          },
          {
            platform,
            mcp: true,
            listTools: () => new Response("catalog unavailable", { status: 503 }),
            context: () => new Response(null, { status: 204 }),
            onEnableBridge: () => {
              failedBridgeEnabled = true;
            },
            onStderr: (chunk) => {
              stderr.push(chunk);
            },
            onExit: (code) => {
              throw new Error(`guarded-exit:${code}`);
            },
          },
        ),
      ).rejects.toThrow("guarded-exit:1");
      assert.isFalse(failedBridgeEnabled);
      assert.include(stderr.join(""), "could not initialize its MCP bridge");

      let failCatalog = true;
      const notices: Array<{ message: string; level: string }> = [];
      const retryable = await loadExtension(
        {
          [EXODUS_PI_MCP_EXTENSION_PATH_ENV]: "/fixture/bridge.ts",
          [EXODUS_PI_TOOL_CEILING_ENV]: JSON.stringify(["tool_search", historyTool, uiTool]),
        },
        {
          platform,
          argv: ["node", "pi", "--no-extensions"],
          mcp: true,
          tools: ["exodus_history_search", "exodus_ui"],
          directTools: ["exodus_history_search"],
          listTools: () =>
            failCatalog ? new Response("catalog unavailable", { status: 503 }) : undefined,
        },
      );
      retryable.active.push(historyTool, uiTool);
      const retryStart = retryable.handlers.get("session_start") as (
        event: object,
        ctx: { model: object; ui: { notify: (message: string, level: string) => void } },
      ) => Promise<void>;
      await retryStart(
        {},
        {
          model: {},
          ui: {
            notify: (message, level) => {
              notices.push({ message, level });
            },
          },
        },
      );
      assert.lengthOf(notices, 1);
      assert.equal(notices[0]?.level, "warning");
      assert.include(notices[0]?.message ?? "", "exodus MCP unavailable:");
      assert.sameMembers(retryable.active, ["tool_search", historyTool, uiTool]);
      assert.isFalse(retryable.nativeTools.has(historyTool));

      failCatalog = false;
      await retryStart(
        {},
        {
          model: {},
          ui: {
            notify: (message, level) => {
              notices.push({ message, level });
            },
          },
        },
      );
      assert.lengthOf(notices, 1);
      assert.isTrue(retryable.nativeTools.has(historyTool));
      assert.isTrue(retryable.nativeTools.has(uiTool));
      assert.sameMembers(retryable.active, ["tool_search", historyTool]);
    },
  );
});

it("waits for the host and resumes only the original cross-project write", async () => {
  const temp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "project-resume-"));
  try {
    const cwd = NodePath.join(temp, "a");
    const other = NodePath.join(temp, "b");
    await NodeFSP.mkdir(cwd);
    await NodeFSP.mkdir(other);
    const target = NodePath.join(other, "note.txt");
    const operations: string[] = [];
    let previews = 0;
    const { handlers, nativeTools } = await loadExtension(
      { [EXODUS_PI_REQUIRE_GUARD_ENV]: "1", [EXODUS_PI_RUNTIME_MODE_ENV]: "approval-required" },
      {
        cwd,
        mcp: true,
        context: () => new Response(null, { status: 204 }),
        projectAccess: async (op) => {
          if (op.tool === "ls") return { status: 200, root: other };
          operations.push(op.id);
          expect(NodeFS.existsSync(target)).toBe(false);
          if (!op.requestId) return { status: 202, requestId: "request" };
          expect(op.requestId).toBe("request");
          return { status: 200, root: other };
        },
        resource: async (event) => {
          if ((event as { file?: { phase: string } }).file?.phase === "preview") previews++;
          expect(event.path).toBe(event.tool === "ls" ? other : target);
          return { status: 200 };
        },
      },
    );
    const input = { path: target, content: "approved once" };
    const hook = handlers.get("tool_call") as ToolCallHook;
    expect(
      await hook(
        { toolName: "write", toolCallId: "write-b", input },
        { cwd, ui: { confirm: async () => false } },
      ),
    ).toBeUndefined();
    expect(operations).toHaveLength(2);
    expect(new Set(operations).size).toBe(1);
    expect(previews).toBe(1);
    expect(NodeFS.existsSync(target)).toBe(false);
    const execute = nativeTools.get("write")!;
    await execute("write-b", input);
    expect(await NodeFSP.readFile(target, "utf8")).toBe("approved once");
    const list = { path: other };
    expect(
      await hook(
        { toolName: "ls", toolCallId: "list-b", input: list },
        { cwd, ui: { confirm: async () => false } },
      ),
    ).toBeUndefined();
    expect(JSON.stringify(await nativeTools.get("ls")!("list-b", list))).toContain("note.txt");
    await expect(execute("write-b", { ...input, content: "replay" })).rejects.toThrow();
    expect(await NodeFSP.readFile(target, "utf8")).toBe("approved once");
  } finally {
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
});

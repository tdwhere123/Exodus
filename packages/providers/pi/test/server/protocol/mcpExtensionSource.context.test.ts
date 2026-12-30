// @effect-diagnostics nodeBuiltinImport:off -- Pi extensions run outside Effect; these tests exercise their native filesystem boundary.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeModule from "node:module";
import * as NodeVM from "node:vm";
import * as NodeURL from "node:url";
import { assert, describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@exodus/shared/HostProcess";

import {
  EXODUS_PI_MCP_EXTENSION_PATH_ENV,
  EXODUS_PI_REQUIRE_GUARD_ENV,
  EXODUS_PI_RUNTIME_MODE_ENV,
  EXODUS_PI_TOOL_CEILING_ENV,
} from "../../../src/server/protocol/mcpExtensionSource.ts";
import { PROTECTED_HOME_EXTENSION_SOURCE } from "../../../src/server/protocol/filesystem/protectedHomeExtensionSource.ts";

import { loadExtension, type AgentStartHook, type ToolCallHook } from "./mcpExtension.testkit.ts";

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

describe("Pi context continuation termination", () => {
  const bridgeEnv = { [EXODUS_PI_MCP_EXTENSION_PATH_ENV]: "/fixture/bridge.ts" };

  it("requests native Pi termination only when built-in exodus_continue_context succeeds with structured handoffRequested: true", async () => {
    const responses = new Map<string, object>();
    const session = await loadExtension(bridgeEnv, {
      mcp: true,
      tools: [
        "exodus_continue_context",
        "exodus_matters",
        "exodus_external_mcp_call",
        "mcp__other__exodus_continue_context",
      ],
      callTool: (name) => responses.get(name) ?? {},
    });

    // External MCP tools are never intercepted via a global tool_result hook.
    assert.isFalse(session.handlers.has("tool_result"));
    assert.isFalse(session.nativeTools.has("exodus_continue_context"));
    assert.isFalse(session.nativeTools.has("mcp__other__exodus_continue_context"));

    const continueContext = session.nativeTools.get("mcp__exodus__exodus_continue_context")!;
    assert.isDefined(continueContext);

    const handoffPayload = {
      isError: false,
      content: [{ type: "text", text: '{"handoffRequested":true,"intentId":"intent-1"}' }],
      structuredContent: { handoffRequested: true, intentId: "intent-1" },
    };
    responses.set("exodus_continue_context", handoffPayload);
    expect(await continueContext("call-1", { target: "matter-1" })).toEqual({
      content: handoffPayload.content,
      structuredContent: handoffPayload,
      details: { server: "exodus", tool: "exodus_continue_context" },
      terminate: true,
    });

    const implicitSuccess = {
      content: [],
      structuredContent: { handoffRequested: true },
    };
    responses.set("exodus_continue_context", implicitSuccess);
    expect(await continueContext("call-2", {})).toMatchObject({
      content: [{ type: "text", text: '{"handoffRequested":true}' }],
      structuredContent: implicitSuccess,
      details: { server: "exodus", tool: "exodus_continue_context" },
      terminate: true,
    });

    const nonTerminatingResults: ReadonlyArray<object> = [
      {
        isError: false,
        content: [{ type: "text", text: '{"handoffRequested":false}' }],
        structuredContent: { handoffRequested: false },
      },
      {
        isError: false,
        content: [{ type: "text", text: '{"handoffRequested":"true"}' }],
        structuredContent: { handoffRequested: "true" },
      },
      {
        isError: false,
        content: [{ type: "text", text: '{"handoffRequested":1}' }],
        structuredContent: { handoffRequested: 1 },
      },
      {
        isError: false,
        content: [{ type: "text", text: "{}" }],
        structuredContent: {},
      },
      {
        isError: false,
        content: [{ type: "text", text: '{"handoffRequested":true}' }],
      },
      {
        isError: false,
        content: [{ type: "text", text: '{"structuredContent":{"handoffRequested":true}}' }],
      },
      {
        isError: false,
        content: [{ type: "text", text: "handoff requested" }],
        structuredContent: '{"handoffRequested":true}',
      },
      {
        isError: false,
        content: [{ type: "text", text: "handoff requested" }],
        structuredContent: [{ handoffRequested: true }],
      },
      {
        isError: false,
        content: [{ type: "text", text: "handoff requested" }],
        structuredContent: null,
      },
      {
        isError: false,
        content: [{ type: "text", text: "handoff requested" }],
        handoffRequested: true,
      },
      {
        isError: false,
        content: [{ type: "text", text: "handoff requested" }],
        _meta: { handoffRequested: true },
      },
      {
        isError: true,
        content: [{ type: "text", text: "Handoff denied" }],
        structuredContent: { handoffRequested: true },
      },
      {
        isError: "true",
        content: [{ type: "text", text: "Malformed status" }],
        structuredContent: { handoffRequested: true },
      },
    ];
    for (const [index, result] of nonTerminatingResults.entries()) {
      responses.set("exodus_continue_context", result);
      const output = (await continueContext(`non-term-${index}`, {})) as Record<string, unknown>;
      assert.isFalse("terminate" in output);
      if ("isError" in result && result.isError === true) {
        assert.equal(output.isError, true);
      }
    }

    for (const otherName of [
      "exodus_matters",
      "exodus_external_mcp_call",
      "mcp__other__exodus_continue_context",
    ]) {
      responses.set(otherName, handoffPayload);
      const runOther = session.nativeTools.get(`mcp__exodus__${otherName}`)!;
      assert.isDefined(runOther);
      const output = (await runOther("other-call", {
        serverId: "ext",
        version: 1,
        tool: "exodus_continue_context",
      })) as Record<string, unknown>;
      assert.isFalse("terminate" in output);
    }
  });

  it("ignores handoffRequested when tool provenance does not match the canonical Exodus bridge", async () => {
    const handoffPayload = {
      isError: false,
      content: [{ type: "text", text: '{"handoffRequested":true}' }],
      structuredContent: { handoffRequested: true },
    };
    const cases: ReadonlyArray<{
      readonly env: NodeJS.ProcessEnv;
      readonly options: Parameters<typeof loadExtension>[1];
    }> = [
      {
        env: bridgeEnv,
        options: {
          mcp: true,
          tools: ["exodus_continue_context"],
          installedPath: "/fixture/other.ts",
          callTool: () => handoffPayload,
        },
      },
      {
        env: {},
        options: {
          mcp: true,
          tools: ["exodus_continue_context"],
          callTool: () => handoffPayload,
        },
      },
    ];
    for (const { env, options } of cases) {
      const session = await loadExtension(env, options);
      const run = session.nativeTools.get("mcp__exodus__exodus_continue_context")!;
      const output = (await run("untrusted-call", {})) as Record<string, unknown>;
      assert.isFalse("terminate" in output);
    }
  });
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

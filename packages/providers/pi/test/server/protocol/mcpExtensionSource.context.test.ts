import { assert, describe, expect, it } from "@effect/vitest";

import {
  EXODUS_PI_MCP_EXTENSION_PATH_ENV,
  EXODUS_PI_REQUIRE_GUARD_ENV,
  EXODUS_PI_RUNTIME_MODE_ENV,
  EXODUS_PI_TOOL_CEILING_ENV,
} from "../../../src/server/protocol/mcpExtensionSource.ts";

import { loadExtension, type AgentStartHook, type ToolCallHook } from "./mcpExtension.testkit.ts";

describe("Pi Run context", () => {
  it("reserves only the approved Bash invocation and finishes a cancelled wait once", async () => {
    let admitted = false;
    const controller = new AbortController();
    const calls: string[] = [];
    const { handlers, nativeTools } = await loadExtension(
      {
        [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
        [EXODUS_PI_RUNTIME_MODE_ENV]: "approval-required",
      },
      {
        mcp: true,
        platform: "linux",
        context: () => new Response(null, { status: 204 }),
        resource: async ({ action }) => {
          if (!admitted) throw new Error("Unexpected resource reservation");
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
    const execute = nativeTools.get("bash")!;
    const event = { toolName: "bash", toolCallId: "shell", input: { command: "echo fixture" } };
    expect((await hook(event, { ui: { confirm: async () => false } }))?.block).toBe(true);
    await expect(execute("shell", event.input)).rejects.toThrow("Missing project approval");
    expect(await hook(event, { ui: { confirm: async () => true } })).toBeUndefined();
    await expect(execute("shell", { command: "echo changed" })).rejects.toThrow(
      "Invalid project approval",
    );
    await expect(execute("shell", event.input)).rejects.toThrow("Missing project approval");
    expect(await hook(event, { ui: { confirm: async () => true } })).toBeUndefined();
    expect(calls).toEqual([]);
    admitted = true;
    await expect(execute("shell", event.input, controller.signal)).rejects.toThrow("aborted");
    await expect(execute("shell", event.input)).rejects.toThrow("Missing project approval");
    expect(calls).toEqual(["reserve", "finish"]);
  });

  it("uses the project card once for the same command without prompting again in Pi", async () => {
    const calls: string[] = [];
    const { handlers, nativeTools } = await loadExtension(
      {
        [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
        [EXODUS_PI_RUNTIME_MODE_ENV]: "approval-required",
      },
      {
        platform: "linux",
        mcp: true,
        context: () => new Response(null, { status: 204 }),
        projectAccess: async (op) => {
          calls.push(op.requestId ?? "request");
          return op.requestId
            ? { status: 200, root: "/fixture" }
            : { status: 202, requestId: "card" };
        },
        resource: async (request) => {
          expect(request).toMatchObject({
            operation: { requestId: "card", tool: "bash", path: "/fixture" },
            shell: { toolCallId: "shell", command: "pwd" },
          });
          calls.push(request.action);
          throw new Error("Capacity unavailable");
        },
      },
    );
    const hook = handlers.get("tool_call") as ToolCallHook;
    const event = { toolName: "bash", toolCallId: "shell", input: { command: "pwd" } };
    const ctx = { ui: { confirm: async () => assert.fail("duplicate prompt") } };
    expect(await hook(event, ctx)).toBeUndefined();
    const execute = nativeTools.get("bash")!;
    await expect(execute("shell", event.input)).rejects.toThrow("Capacity unavailable");
    await expect(execute("shell", event.input)).rejects.toThrow("Missing project approval");
    expect(calls).toEqual(["request", "card", "reserve"]);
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

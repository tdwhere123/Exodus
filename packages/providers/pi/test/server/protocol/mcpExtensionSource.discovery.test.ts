import { assert, expect, it } from "@effect/vitest";
import {
  EXODUS_PI_MCP_EXTENSION_PATH_ENV,
  EXODUS_PI_REQUIRE_GUARD_ENV,
  EXODUS_PI_RUNTIME_MODE_ENV,
  EXODUS_PI_TOOL_CEILING_ENV,
} from "../../../src/server/protocol/mcpExtensionSource.ts";
import { loadExtension, startSession, type ToolCallHook } from "./mcpExtension.testkit.ts";

it.each(["linux", "win32", "darwin"] as const)(
  "discovers authorized Host tools in Chinese and preserves the frozen ceiling on %s",
  async (platform) => {
    const worker = "mcp__exodus__exodus_start_worker";
    const extensions = "mcp__exodus__exodus_extensions";
    const denied = "mcp__exodus__exodus_environment_read";
    const calls: string[] = [];
    const env = {
      [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
      [EXODUS_PI_MCP_EXTENSION_PATH_ENV]: "/fixture/bridge.ts",
      [EXODUS_PI_RUNTIME_MODE_ENV]: "full-access",
      [EXODUS_PI_TOOL_CEILING_ENV]: JSON.stringify(["tool_search", worker, extensions]),
    };
    const options = {
      platform,
      mcp: true,
      tools: [
        "exodus_start_worker",
        "exodus_extensions",
        "exodus_environment_read",
        "delegate_task",
      ],
      directTools: [],
      toolMetadata: {
        exodus_start_worker: { description: "委派 Worker 执行已授权的工作。" },
        exodus_extensions: { description: "搜索扩展并请求安装，必须由用户批准。" },
        exodus_environment_read: { description: "隐藏目录，委派和扩展都不能授予读取。" },
        delegate_task: { description: "隐藏本地委派。" },
      },
      context: () => new Response(null, { status: 204 }),
      callTool(name: string) {
        calls.push(name);
        return { isError: true, content: [{ type: "text", text: "Host admission denied" }] };
      },
    };
    const session = await loadExtension(env, options);
    await startSession(session);
    assert.sameMembers(session.active, ["tool_search"]);
    const search = session.nativeTools.get("tool_search")!;
    expect(await search("worker-cn", { query: "请帮我委派一个任务" })).toMatchObject({
      details: { tools: [worker] },
    });
    expect(await search("extensions-mixed", { query: "extensions 安装" })).toMatchObject({
      details: { tools: [extensions] },
    });
    expect(await search("worker-en", { query: "exodus_start_worker" })).toMatchObject({
      details: { tools: [] },
      content: [{ type: "text", text: expect.stringContaining("[already active]") }],
    });
    expect(await search("excluded-cn", { query: "隐藏" })).toMatchObject({
      content: [{ type: "text", text: "No matching tools found" }],
      details: { tools: [] },
    });
    assert.sameMembers(session.active, ["tool_search", worker, extensions]);
    assert.isFalse(session.nativeTools.has(denied));
    assert.isFalse(session.nativeTools.has("mcp__exodus__delegate_task"));
    // Discovery never substitutes for the Host's live execution decision.
    for (const name of [worker, extensions]) {
      expect(await session.nativeTools.get(name)!("denied", {})).toMatchObject({
        isError: true,
        content: [{ type: "text", text: "Host admission denied" }],
      });
    }
    expect(calls).toEqual(["exodus_start_worker", "exodus_extensions"]);

    const narrowed = await loadExtension(
      { ...env, [EXODUS_PI_TOOL_CEILING_ENV]: JSON.stringify(["tool_search"]) },
      options,
    );
    await startSession(narrowed);
    expect(
      await narrowed.nativeTools.get("tool_search")!("narrowed", { query: "委派 扩展" }),
    ).toMatchObject({ details: { tools: [] } });
    const hook = narrowed.handlers.get("tool_call") as ToolCallHook;
    for (const name of [worker, extensions, denied]) {
      assert.isFalse(narrowed.nativeTools.has(name));
      assert.isTrue(
        (
          await hook(
            { toolName: name, input: {} },
            {
              ui: { confirm: async () => assert.fail("denied tools must not prompt") },
            },
          )
        )?.block,
      );
    }
    expect(calls).toHaveLength(2);
  },
);

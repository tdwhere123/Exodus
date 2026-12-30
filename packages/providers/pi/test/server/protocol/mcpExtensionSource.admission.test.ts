import { assert, describe, expect, it } from "@effect/vitest";
import {
  EXODUS_PI_MCP_EXTENSION_PATH_ENV,
  EXODUS_PI_REQUIRE_GUARD_ENV,
  EXODUS_PI_RUNTIME_MODE_ENV,
  EXODUS_PI_TOOL_CEILING_ENV,
} from "../../../src/server/protocol/mcpExtensionSource.ts";
import { loadExtension, type ToolCallHook } from "./mcpExtension.testkit.ts";
describe("protected business tool admission", () => {
  const directBusinessTools = ["exodus_history_search", "exodus_hosts_list"] as const;
  const deferredBusinessTools = ["exodus_environment_read", "exodus_matters", "exodus_ui"] as const;
  const requestProjectAccessShort = "exodus_request_project_access";
  const requestProjectAccessTool = `mcp__exodus__${requestProjectAccessShort}`;
  const managedDesktopReadTools = ["read", "ls"] as const;
  const blockedDesktopLocalTools = ["write", "edit", "grep", "find", "bash"] as const;
  const localTools = [...managedDesktopReadTools, ...blockedDesktopLocalTools] as const;
  const toolMetadata = {
    exodus_history_search: {
      description: "Search visible conversation history.",
      annotations: { readOnlyHint: true },
    },
    exodus_hosts_list: {
      description: "List available execution hosts.",
      annotations: { readOnlyHint: true },
    },
    exodus_request_project_access: {
      description: "Request user approval to access a local project directory.",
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
    "reconciles trusted business tools, preserves structured errors, and re-intersects branch recovery on simulated %s",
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
        tools: [
          ...directBusinessTools,
          ...deferredBusinessTools,
          requestProjectAccessShort,
          "delegate_task",
        ],
        directTools: [...directBusinessTools, requestProjectAccessShort],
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
              { type: "toolCall", name: "ls" },
              { type: "toolCall", name: requestProjectAccessTool },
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
          "ls",
          "bash",
          "exodus_ui",
          uiTool,
          mattersTool,
          requestProjectAccessTool,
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
      assert.isFalse(session.nativeTools.has("read"));
      assert.isFalse(session.nativeTools.has("ls"));
      assert.isFalse(session.nativeTools.has(requestProjectAccessTool));

      const search = session.nativeTools.get("tool_search");
      assert.isDefined(search);
      const found = (await search!("find-ui", { query: "exodus_ui" })) as {
        readonly details?: { readonly tools?: ReadonlyArray<string> };
      };
      assert.deepEqual(found.details?.tools, [uiTool]);
      assert.include(session.active, uiTool);

      // Pi can switch sessions inside the same process without a session_tree event.
      await reconcile(session, "session_start");
      assert.sameMembers(session.active, ["tool_search", historyTool, hostsTool]);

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

      await reconcile(session, "session_tree", [
        {
          type: "message",
          message: {
            role: "toolResult",
            toolName: "tool_search",
            details: { tools: [uiTool, "bash", "read", "ls"] },
          },
        },
      ]);
      assert.sameMembers(session.active, ["tool_search", historyTool, hostsTool, uiTool]);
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

      const other = await loadExtension(env, {
        ...options,
        installedPath: "/fixture/unrelated.ts",
      });
      await reconcile(other, "session_start", priorBranch);
      assert.deepEqual(other.active, []);
      await expect(other.nativeTools.get(uiTool)!("wrong-registration", args)).rejects.toThrow();
      const otherHook = other.handlers.get("tool_call") as ToolCallHook;
      const noPrompt = {
        ui: { confirm: async () => assert.fail("untrusted tools must be rejected") },
      };
      for (const toolName of ["tool_search", historyTool, uiTool, "read", "ls"]) {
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

      const emptyRun = await loadExtension({ ...env, [EXODUS_PI_TOOL_CEILING_ENV]: "[]" }, options);
      await reconcile(emptyRun, "session_tree", priorBranch);
      assert.deepEqual(emptyRun.active, []);
      assert.isFalse(emptyRun.nativeTools.has(uiTool));
      assert.isFalse(emptyRun.nativeTools.has("tool_search"));
      assert.lengthOf(calls, 2);
    },
  );

  it.each(["win32", "darwin"] as const)(
    "enforces managed read/ls admission, tool provenance, approval, search-off, and blocked local execution denial on simulated %s",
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
          requestProjectAccessTool,
          ...localTools,
        ]),
      };
      const options = {
        platform,
        mcp: true,
        tools: [
          ...directBusinessTools,
          ...deferredBusinessTools,
          requestProjectAccessShort,
          "delegate_task",
        ],
        directTools: [...directBusinessTools, requestProjectAccessShort],
        toolMetadata,
        context: () => new Response(null, { status: 204 }),
      };

      const fullAccess = await loadExtension(env, options);
      fullAccess.active.push(...localTools);
      await (
        fullAccess.handlers.get("session_start") as (
          e: object,
          c: { model: object; ui: { notify: typeof assert.fail } },
        ) => Promise<void>
      )({}, { model: {}, ui: { notify: assert.fail } });
      assert.isUndefined(fullAccess.bash);
      for (const managedTool of managedDesktopReadTools) {
        assert.isTrue(fullAccess.nativeTools.has(managedTool));
        assert.include(fullAccess.active, managedTool);
      }
      for (const blockedLocal of blockedDesktopLocalTools) {
        assert.isFalse(fullAccess.nativeTools.has(blockedLocal));
        assert.notInclude(fullAccess.active, blockedLocal);
      }
      assert.sameMembers(
        [...fullAccess.nativeTools.keys()],
        [
          ...managedDesktopReadTools,
          "tool_search",
          historyTool,
          hostsTool,
          uiTool,
          requestProjectAccessTool,
        ],
      );
      const fullHook = fullAccess.handlers.get("tool_call") as ToolCallHook;
      const noPrompt = {
        ui: { confirm: async () => assert.fail("unsupported or trusted tools must not prompt") },
      };
      assert.isUndefined(
        await fullHook({ toolName: "read", input: { path: "note.txt" } }, noPrompt),
      );
      assert.isUndefined(await fullHook({ toolName: "ls", input: { path: "." } }, noPrompt));
      for (const allowedName of [
        "tool_search",
        historyTool,
        hostsTool,
        requestProjectAccessTool,
      ]) {
        assert.isUndefined(await fullHook({ toolName: allowedName, input: {} }, noPrompt));
      }
      assert.notInclude(fullAccess.active, uiTool);
      assert.isTrue((await fullHook({ toolName: uiTool, input: {} }, noPrompt))?.block);
      const fullFound = (await fullAccess.nativeTools.get("tool_search")!("find-ui", {
        query: "exodus_ui",
      })) as { readonly details?: { readonly tools?: ReadonlyArray<string> } };
      assert.deepEqual(fullFound.details?.tools, [uiTool]);
      assert.include(fullAccess.active, uiTool);
      assert.include(fullAccess.active, "read");
      assert.include(fullAccess.active, "ls");
      assert.isUndefined(await fullHook({ toolName: uiTool, input: {} }, noPrompt));
      for (const blockedName of [
        ...blockedDesktopLocalTools,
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
      untrusted.active.push(
        ...managedDesktopReadTools,
        "tool_search",
        historyTool,
        hostsTool,
        uiTool,
        requestProjectAccessTool,
      );
      await (
        untrusted.handlers.get("session_start") as (
          e: object,
          c: { model: object; ui: { notify: typeof assert.fail } },
        ) => Promise<void>
      )({}, { model: {}, ui: { notify: assert.fail } });
      assert.deepEqual(untrusted.active, []);
      const untrustedHook = untrusted.handlers.get("tool_call") as ToolCallHook;
      for (const toolName of [
        ...managedDesktopReadTools,
        requestProjectAccessTool,
        "tool_search",
        historyTool,
        uiTool,
      ]) {
        assert.isTrue((await untrustedHook({ toolName, input: {} }, noPrompt))?.block);
      }

      const missingExtensionPathEnv = { ...env };
      delete missingExtensionPathEnv[EXODUS_PI_MCP_EXTENSION_PATH_ENV];
      const missingExtensionPath = await loadExtension(missingExtensionPathEnv, options);
      missingExtensionPath.active.push(
        ...managedDesktopReadTools,
        "tool_search",
        historyTool,
        requestProjectAccessTool,
      );
      await (
        missingExtensionPath.handlers.get("session_start") as (
          e: object,
          c: { model: object; ui: { notify: typeof assert.fail } },
        ) => Promise<void>
      )({}, { model: {}, ui: { notify: assert.fail } });
      assert.deepEqual(missingExtensionPath.active, []);
      const missingPathHook = missingExtensionPath.handlers.get("tool_call") as ToolCallHook;
      for (const toolName of [
        ...managedDesktopReadTools,
        requestProjectAccessTool,
        "tool_search",
        historyTool,
      ]) {
        assert.isTrue((await missingPathHook({ toolName, input: {} }, noPrompt))?.block);
      }

      const approvalRequired = await loadExtension(
        { ...env, [EXODUS_PI_RUNTIME_MODE_ENV]: "approval-required" },
        options,
      );
      approvalRequired.active.push(...localTools);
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
      assert.isUndefined(
        await approvalHook({ toolName: requestProjectAccessTool, input: {} }, approvalCtx),
      );
      assert.isUndefined(
        await approvalHook({ toolName: "read", input: { path: "note.txt" } }, approvalCtx),
      );
      assert.isUndefined(
        await approvalHook({ toolName: "ls", input: { path: "." } }, approvalCtx),
      );
      assert.notInclude(approvalRequired.active, uiTool);
      assert.isTrue((await approvalHook({ toolName: uiTool, input: {} }, approvalCtx))?.block);
      assert.deepEqual(confirmations, []);
      const approvalFound = (await approvalRequired.nativeTools.get("tool_search")!("find-ui", {
        query: "exodus_ui",
      })) as { readonly details?: { readonly tools?: ReadonlyArray<string> } };
      assert.deepEqual(approvalFound.details?.tools, [uiTool]);
      assert.include(approvalRequired.active, uiTool);
      assert.isTrue((await approvalHook({ toolName: uiTool, input: {} }, approvalCtx))?.block);
      for (const blockedName of [...blockedDesktopLocalTools, "mcp__exodus__delegate_task"]) {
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
      searchOff.active.push("read", "ls", "bash");
      await (
        searchOff.handlers.get("session_start") as (
          e: object,
          c: { model: object; ui: { notify: typeof assert.fail } },
        ) => Promise<void>
      )({}, { model: {}, ui: { notify: assert.fail } });
      assert.equal(listHeaders[0]?.["t3-tool-exposure"], "direct");
      assert.isFalse(searchOff.nativeTools.has("tool_search"));
      assert.isFalse(searchOff.nativeTools.has("read"));
      assert.isFalse(searchOff.nativeTools.has("ls"));
      assert.sameMembers(searchOff.active, [historyTool, hostsTool]);
      const searchOffHook = searchOff.handlers.get("tool_call") as ToolCallHook;
      assert.isUndefined(await searchOffHook({ toolName: historyTool, input: {} }, noPrompt));
      for (const blockedName of ["tool_search", uiTool, "read", "ls"]) {
        assert.isTrue((await searchOffHook({ toolName: blockedName, input: {} }, noPrompt))?.block);
      }

      const searchOffWithReadLs = await loadExtension(
        {
          ...env,
          [EXODUS_PI_TOOL_CEILING_ENV]: JSON.stringify([
            historyTool,
            hostsTool,
            uiTool,
            ...managedDesktopReadTools,
          ]),
        },
        options,
      );
      searchOffWithReadLs.active.push(...localTools, uiTool);
      await (
        searchOffWithReadLs.handlers.get("session_start") as (
          e: object,
          c: { model: object; ui: { notify: typeof assert.fail } },
        ) => Promise<void>
      )({}, { model: {}, ui: { notify: assert.fail } });
      assert.isFalse(searchOffWithReadLs.nativeTools.has("tool_search"));
      assert.isTrue(searchOffWithReadLs.nativeTools.has("read"));
      assert.isTrue(searchOffWithReadLs.nativeTools.has("ls"));
      assert.sameMembers(searchOffWithReadLs.active, [
        ...managedDesktopReadTools,
        historyTool,
        hostsTool,
      ]);
      const searchOffReadHook = searchOffWithReadLs.handlers.get("tool_call") as ToolCallHook;
      assert.isUndefined(
        await searchOffReadHook({ toolName: "read", input: { path: "note.txt" } }, noPrompt),
      );
      assert.isUndefined(
        await searchOffReadHook({ toolName: "ls", input: { path: "." } }, noPrompt),
      );
      for (const blockedName of ["tool_search", uiTool, ...blockedDesktopLocalTools]) {
        assert.isTrue(
          (await searchOffReadHook({ toolName: blockedName, input: {} }, noPrompt))?.block,
        );
      }
    },
  );

  it.each(["linux", "win32", "darwin"] as const)(
    "admits frozen business tools, tool_search, and managed read/ls on %s while keeping write, edit, search, and shell disabled on simulated Windows and macOS",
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
        toolMetadata,
        context: () => new Response(null, { status: 204 }),
        callTool(name, args) {
          calls.push({ name, args });
          return { content: [{ type: "text", text: `ok:${name}` }] };
        },
      });
      session.active.push(...localTools);

      const sessionStart = session.handlers.get("session_start") as (
        event: object,
        ctx: { model: object; ui: { notify: typeof assert.fail } },
      ) => Promise<void>;
      await sessionStart({}, { model: {}, ui: { notify: assert.fail } });

      assert.sameMembers(session.active, [
        ...(platform === "linux" ? [...localTools] : [...managedDesktopReadTools]),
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
      assert.include(session.active, "read");
      assert.include(session.active, "ls");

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
      assert.isUndefined(await hook({ toolName: "read", input: { path: "note.txt" } }, ctx));
      assert.isUndefined(await hook({ toolName: "ls", input: { path: "." } }, ctx));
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
        for (const managedTool of managedDesktopReadTools) {
          assert.isTrue(session.nativeTools.has(managedTool));
        }
        for (const blockedLocal of blockedDesktopLocalTools) {
          assert.isFalse(session.nativeTools.has(blockedLocal));
          assert.isTrue((await hook({ toolName: blockedLocal, input: {} }, ctx))?.block);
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
      if (platform !== "linux") {
        session.active.push(
          "read",
          "ls",
          "bash",
          "tool_search",
          "mcp__exodus__exodus_history_search",
        );
      } else {
        session.active.push("mcp__exodus__exodus_history_search");
      }
      const sessionStart = session.handlers.get("session_start") as (
        event: object,
        ctx: { model: object; ui: { notify: typeof assert.fail } },
      ) => Promise<void>;
      await sessionStart({}, { model: {}, ui: { notify: assert.fail } });

      assert.deepEqual(session.active, []);
      assert.isUndefined(session.bash);
      assert.isFalse(session.nativeTools.has("read"));
      assert.isFalse(session.nativeTools.has("ls"));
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
        "ls",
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
              "ls",
              "bash",
            ]),
          },
          {
            platform,
            mcp: true,
            tools: [...directBusinessTools, ...deferredBusinessTools],
            directTools: directBusinessTools,
            toolMetadata,
            listHeaders,
            context: () => new Response(null, { status: 204 }),
          },
        );
        session.active.splice(
          0,
          session.active.length,
          "read",
          "ls",
          ...(platform === "linux" ? [] : ["write"]),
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
                      { type: "toolCall", name: "ls" },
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
          ...(platform === "linux" ? ["read", "ls", "bash"] : ["read", "ls"]),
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
          assert.isTrue(session.nativeTools.has("read"));
          assert.isTrue(session.nativeTools.has("ls"));
          assert.isFalse(session.nativeTools.has("write"));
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
          assert.include(session.active, "read");
          assert.include(session.active, "ls");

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
          assert.isUndefined(await hook({ toolName: "read", input: { path: "note.txt" } }, ctx));
          assert.isUndefined(await hook({ toolName: "ls", input: { path: "." } }, ctx));
          for (const blocked of [
            "tool_search",
            "mcp__exodus__exodus_ui",
            "mcp__exodus__exodus_matters",
            "write",
            ...(platform === "linux" ? [] : ["bash"]),
          ]) {
            assert.isTrue((await hook({ toolName: blocked, input: {} }, ctx))?.block);
          }
        }
      }
    },
  );

  it.each(["win32", "darwin"] as const)(
    "keeps managed read/ls and project access closed on simulated %s when unauthorized or missing the transport guard",
    async (platform) => {
      const historyTool = "mcp__exodus__exodus_history_search";
      const noPrompt = {
        ui: { confirm: async () => assert.fail("closed or read-only checks must not prompt") },
      };

      const stderr: string[] = [];
      await expect(
        loadExtension(
          {
            [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
            [EXODUS_PI_MCP_EXTENSION_PATH_ENV]: "/fixture/bridge.ts",
            [EXODUS_PI_RUNTIME_MODE_ENV]: "full-access",
            [EXODUS_PI_TOOL_CEILING_ENV]: JSON.stringify(["read", "ls", historyTool]),
          },
          {
            platform,
            mcp: true,
            tools: ["exodus_history_search"],
            directTools: ["exodus_history_search"],
            onStderr: (chunk) => {
              stderr.push(chunk);
            },
            onExit: (code) => {
              throw new Error(`guarded-exit:${code}`);
            },
          },
        ),
      ).rejects.toThrow("guarded-exit:1");
      assert.include(stderr.join(""), "transport guard");

      const guardWithoutRequireFlag = await loadExtension(
        {
          [EXODUS_PI_MCP_EXTENSION_PATH_ENV]: "/fixture/bridge.ts",
          [EXODUS_PI_RUNTIME_MODE_ENV]: "full-access",
          [EXODUS_PI_TOOL_CEILING_ENV]: JSON.stringify(["read", "ls", "tool_search", historyTool]),
        },
        {
          platform,
          mcp: true,
          tools: ["exodus_history_search"],
          directTools: ["exodus_history_search"],
          context: () => new Response(null, { status: 204 }),
        },
      );
      guardWithoutRequireFlag.active.push("read", "ls", "tool_search", historyTool);
      await (
        guardWithoutRequireFlag.handlers.get("session_start") as (
          e: object,
          c: { model: object; ui: { notify: typeof assert.fail } },
        ) => Promise<void>
      )({}, { model: {}, ui: { notify: assert.fail } });
      assert.isFalse(guardWithoutRequireFlag.nativeTools.has("read"));
      assert.isFalse(guardWithoutRequireFlag.nativeTools.has("ls"));
      assert.notInclude(guardWithoutRequireFlag.active, "read");
      assert.notInclude(guardWithoutRequireFlag.active, "ls");
      const guardOnlyHook = guardWithoutRequireFlag.handlers.get("tool_call") as ToolCallHook;
      assert.isTrue((await guardOnlyHook({ toolName: "read", input: {} }, noPrompt))?.block);
      assert.isTrue((await guardOnlyHook({ toolName: "ls", input: {} }, noPrompt))?.block);

      const unguarded = await loadExtension(
        {
          [EXODUS_PI_MCP_EXTENSION_PATH_ENV]: "/fixture/bridge.ts",
          [EXODUS_PI_RUNTIME_MODE_ENV]: "full-access",
          [EXODUS_PI_TOOL_CEILING_ENV]: JSON.stringify(["read", "ls", historyTool]),
        },
        {
          platform,
          mcp: true,
          tools: ["exodus_history_search"],
          directTools: ["exodus_history_search"],
        },
      );
      assert.isFalse(unguarded.nativeTools.has("read"));
      assert.isFalse(unguarded.nativeTools.has("ls"));

      for (const [allowed, denied] of [
        ["read", "ls"],
        ["ls", "read"],
      ] as const) {
        const single = await loadExtension(
          {
            [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
            [EXODUS_PI_MCP_EXTENSION_PATH_ENV]: "/fixture/bridge.ts",
            [EXODUS_PI_RUNTIME_MODE_ENV]: "full-access",
            [EXODUS_PI_TOOL_CEILING_ENV]: JSON.stringify([allowed]),
          },
          {
            platform,
            mcp: true,
            tools: [requestProjectAccessShort],
            directTools: [requestProjectAccessShort],
            context: () => new Response(null, { status: 204 }),
          },
        );
        single.active.push("read", "ls", "write", "bash", requestProjectAccessTool);
        await (
          single.handlers.get("session_start") as (
            e: object,
            c: { model: object; ui: { notify: typeof assert.fail } },
          ) => Promise<void>
        )({}, { model: {}, ui: { notify: assert.fail } });
        assert.isTrue(single.nativeTools.has(allowed));
        assert.isFalse(single.nativeTools.has(denied));
        assert.isFalse(single.nativeTools.has(requestProjectAccessTool));
        assert.deepEqual(single.active, [allowed]);
        const singleHook = single.handlers.get("tool_call") as ToolCallHook;
        assert.isUndefined(
          await singleHook(
            { toolName: allowed, input: allowed === "read" ? { path: "note.txt" } : { path: "." } },
            noPrompt,
          ),
        );
        assert.isTrue((await singleHook({ toolName: denied, input: {} }, noPrompt))?.block);
        assert.isTrue(
          (await singleHook({ toolName: requestProjectAccessTool, input: {} }, noPrompt))?.block,
        );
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
      assert.isFalse(validEmpty.nativeTools.has("read"));
      assert.isFalse(validEmpty.nativeTools.has("ls"));
      assert.isFalse(validEmpty.nativeTools.has(historyTool));
      const emptySearch = (await validEmpty.nativeTools.get("tool_search")!("search-empty", {
        query: "exodus_history_search",
      })) as {
        readonly content: ReadonlyArray<{ readonly text?: string }>;
        readonly details?: { readonly tools?: ReadonlyArray<string> };
      };
      assert.deepEqual(emptySearch.details?.tools, []);
      assert.equal(emptySearch.content[0]?.text, "No matching tools found");

      for (const response of [
        new Response("catalog unavailable", { status: 503 }),
        Response.json({ jsonrpc: "2.0", result: {} }),
      ]) {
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
              listTools: () => response,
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
      }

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

import { assert, describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@exodus/contracts/protocol/identity";
import { foreignSubprocessEnvironment } from "@exodus/shared/testing/subprocessEnvironment";

import {
  EXODUS_MCP_BEARER_ENV,
  EXODUS_MCP_URL_ENV,
  EXODUS_PI_RUNTIME_MODE_ENV,
  EXODUS_PI_MCP_EXTENSION_PATH_ENV,
  EXODUS_PI_ALLOWED_SKILLS_ENV,
  EXODUS_PI_REQUIRE_GUARD_ENV,
  EXODUS_PI_REQUIRE_MCP_ENV,
  EXODUS_PI_TOOL_CEILING_ENV,
} from "../../../src/server/protocol/mcpExtensionSource.ts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as NodePath from "effect/Path";
import * as NodeFS from "effect/FileSystem";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  buildPiRpcLaunch,
  materializePiExodusMcpExtension,
  resolvePiLaunchArgs,
} from "../../../src/server/protocol/mcpInjection.ts";
import { PI_EXODUS_MCP_EXTENSION_SOURCE } from "../../../src/server/protocol/mcpExtensionSource.ts";
import { PI_EXECUTION_GUARD_ENV } from "../../../src/server/protocol/transportGuardSource.ts";

const threadId = ThreadId.make("thread-pi-exodus-mcp");

const mcpSession = {
  environmentId: EnvironmentId.make("environment-pi-exodus-mcp"),
  threadId,
  providerSessionId: "mcp-session-pi",
  providerInstanceId: ProviderInstanceId.make("pi"),
  endpoint: "http://127.0.0.1:43123/mcp",
  authorizationHeader: "Bearer secret-pi-token",
  browserToolsAvailable: true,
};

describe("pi Exodus MCP injection", () => {
  it("replaces user tool selectors and passes the same frozen IDs to the bridge", () => {
    const launch = buildPiRpcLaunch({
      launchArgs: ["--tools", "bash", "-xt=read", "-nt", "--offline"],
      environment: { [EXODUS_PI_TOOL_CEILING_ENV]: '["bash"]' },
      mcpSession,
      extensionPath: "/tmp/bridge.ts",
      toolCeiling: {
        allowedToolIds: ["read", "mcp__exodus__delegate_task"],
      },
      requireAuthorizedContext: true,
    });
    expect(launch.args).toEqual([
      "--mode",
      "rpc",
      "--offline",
      "--tools",
      "read,mcp__exodus__delegate_task",
      "--extension",
      "/tmp/bridge.ts",
    ]);
    expect(launch.env[EXODUS_PI_TOOL_CEILING_ENV]).toBe('["read","mcp__exodus__delegate_task"]');
    expect(launch.env[EXODUS_PI_REQUIRE_MCP_ENV]).toBe("1");
  });

  it.each([
    undefined,
    { ...mcpSession, endpoint: "" },
    { ...mcpSession, authorizationHeader: "Bearer " },
  ])("rejects an authorized launch with missing session credentials", (credentials) => {
    expect(() =>
      buildPiRpcLaunch({
        launchArgs: [],
        environment: { [EXODUS_MCP_URL_ENV]: "stale", [EXODUS_MCP_BEARER_ENV]: "stale" },
        mcpSession: credentials,
        extensionPath: "/tmp/bridge.ts",
        requireAuthorizedContext: true,
      }),
    ).toThrow("Authorized Pi execution requires");
  });

  it("always adds the permission bridge and configures MCP when available", () => {
    const resolvedArgs = resolvePiLaunchArgs(
      "--extension=/home/user/.pi/agent/extensions/demo.ts --session-dir=/tmp/pi-sessions --provider=anthropic --model=claude-sonnet --tools='' --name=-review --extension-flag=kept",
    );
    assert.isTrue(resolvedArgs.ok);
    if (!resolvedArgs.ok) return;
    const launch = buildPiRpcLaunch({
      launchArgs: resolvedArgs.args,
      environment: {
        ...foreignSubprocessEnvironment,
        OSC7577_TOKEN: "terminal-resume-fixture",
        osc7577_token: "lowercase-terminal-resume-fixture",
        [EXODUS_MCP_BEARER_ENV]: "old-run-token",
        EXODUS_THREAD_ID: "old-thread",
        exodus_thread_id: "older-thread",
        PATH: "/usr/bin",
      },
      threadId: mcpSession.threadId,
      mcpSession,
      extensionPath: "/tmp/cache/pi-exodus-mcp-extension.ts",
      runtimeMode: "approval-required",
    });
    assert.deepEqual(launch.args, [
      "--mode",
      "rpc",
      "--extension",
      "/home/user/.pi/agent/extensions/demo.ts",
      "--session-dir",
      "/tmp/pi-sessions",
      "--provider",
      "anthropic",
      "--model",
      "claude-sonnet",
      "--tools",
      "",
      "--name",
      "-review",
      "--extension-flag=kept",
      "--extension",
      "/tmp/cache/pi-exodus-mcp-extension.ts",
    ]);
    assert.notInclude(launch.args, "--no-extensions");
    assert.equal(launch.env[EXODUS_MCP_URL_ENV], "http://127.0.0.1:43123/mcp");
    assert.equal(launch.env[EXODUS_MCP_BEARER_ENV], "secret-pi-token");
    assert.equal(launch.env.EXODUS_THREAD_ID, mcpSession.threadId);
    assert.notProperty(launch.env, "exodus_thread_id");
    assert.notProperty(launch.env, "OSC7577_TOKEN");
    assert.notProperty(launch.env, "osc7577_token");
    assert.equal(launch.env.PATH, "/usr/bin");
    for (const key of Object.keys(foreignSubprocessEnvironment)) {
      assert.notProperty(launch.env, key);
    }
    assert.equal(launch.env[EXODUS_PI_RUNTIME_MODE_ENV], "approval-required");
    assert.equal(
      launch.env[EXODUS_PI_MCP_EXTENSION_PATH_ENV],
      "/tmp/cache/pi-exodus-mcp-extension.ts",
    );

    const permissionOnly = buildPiRpcLaunch({
      launchArgs: [],
      environment: {
        [EXODUS_MCP_URL_ENV]: "http://127.0.0.1:9999/stale",
        [EXODUS_MCP_BEARER_ENV]: "stale-token",
        [EXODUS_PI_MCP_EXTENSION_PATH_ENV]: "/stale/extension.ts",
        [EXODUS_PI_REQUIRE_MCP_ENV]: "1",
        [EXODUS_PI_TOOL_CEILING_ENV]: '["read"]',
      },
      mcpSession: undefined,
      extensionPath: "/tmp/cache/pi-exodus-mcp-extension.ts",
      runtimeMode: "auto-accept-edits",
    });
    assert.deepEqual(permissionOnly.args, [
      "--mode",
      "rpc",
      "--extension",
      "/tmp/cache/pi-exodus-mcp-extension.ts",
    ]);
    assert.isUndefined(permissionOnly.env[EXODUS_MCP_URL_ENV]);
    assert.isUndefined(permissionOnly.env[EXODUS_MCP_BEARER_ENV]);
    assert.isUndefined(permissionOnly.env[EXODUS_PI_REQUIRE_MCP_ENV]);
    assert.isUndefined(permissionOnly.env[EXODUS_PI_TOOL_CEILING_ENV]);
    assert.equal(permissionOnly.env[EXODUS_PI_RUNTIME_MODE_ENV], "auto-accept-edits");
    assert.equal(
      permissionOnly.env[EXODUS_PI_MCP_EXTENSION_PATH_ENV],
      "/tmp/cache/pi-exodus-mcp-extension.ts",
    );
  });

  it("forces tools and user extensions off for unattended text generation", () => {
    const launch = buildPiRpcLaunch({
      launchArgs: [
        "--tools",
        "read,write",
        "--extension",
        "/home/user/.pi/agent/extensions/demo.ts",
        "--extension=./second.ts",
        "--provider",
        "anthropic",
      ],
      environment: {
        PATH: "/usr/bin",
        [EXODUS_MCP_URL_ENV]: "http://127.0.0.1:9999/stale",
        [EXODUS_MCP_BEARER_ENV]: "stale-token",
        [EXODUS_PI_RUNTIME_MODE_ENV]: "full-access",
        [EXODUS_PI_MCP_EXTENSION_PATH_ENV]: "/stale/extension.ts",
        [EXODUS_PI_ALLOWED_SKILLS_ENV]: "[]",
        [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
        [EXODUS_PI_REQUIRE_MCP_ENV]: "1",
        [EXODUS_PI_TOOL_CEILING_ENV]: '["read"]',
        [PI_EXECUTION_GUARD_ENV]: "stale-context",
        EXODUS_PI_BIN: "/stale/pi",
        [["T3", "_MCP", "_BEARER_TOKEN"].join("")]: "legacy-bearer",
        [["T3", "_PI", "_EXECUTION_GUARD"].join("")]: "legacy-guard",
        exodus_mcp_bearer_token: "lowercase-bearer",
        exodus_pi_runtime_mode: "lowercase-mode",
      },
      mcpSession,
      extensionPath: "/tmp/cache/pi-exodus-mcp-extension.ts",
      sessionPath: "/fake/persisted.jsonl",
      ephemeral: true,
      shortLived: true,
      disableExtensions: true,
      disableTools: true,
    });
    assert.deepEqual(launch.args, [
      "--mode",
      "rpc",
      "--no-session",
      "--provider",
      "anthropic",
      "--offline",
      "--no-extensions",
      "--no-tools",
    ]);
    assert.deepEqual(launch.env, { PATH: "/usr/bin" });
    const alreadyOffline = buildPiRpcLaunch({
      launchArgs: ["--offline"],
      environment: {},
      mcpSession: undefined,
      extensionPath: undefined,
      ephemeral: true,
      shortLived: true,
    });
    assert.deepEqual(alreadyOffline.args, ["--mode", "rpc", "--no-session", "--offline"]);
    assert.deepInclude(resolvePiLaunchArgs("--mode text"), {
      ok: false,
      message: "Pi launch argument '--mode' is controlled by Exodus and cannot be overridden.",
    });
    assert.deepInclude(resolvePiLaunchArgs("--session old.jsonl"), { ok: false });
    assert.deepInclude(resolvePiLaunchArgs("prompt pi immediately"), { ok: false });
    assert.deepInclude(resolvePiLaunchArgs("--plan @instructions.md"), { ok: false });
  });

  it.each([
    "--agent-dir /alternate",
    "--agent-dir=/alternate",
    "--name --agent-dir /alternate",
    "--name=--agent-dir /alternate",
  ])("rejects a CLI profile override in %s before Pi can scan it", (args) => {
    expect(resolvePiLaunchArgs(args)).toEqual({
      ok: false,
      message: expect.stringContaining("'--agent-dir' is controlled by Exodus"),
    });
  });

  it("rejects --provider without --model, which Pi refuses at startup", () => {
    const rejection = {
      ok: false,
      message: "Pi launch argument '--provider' requires '--model'.",
    };
    assert.deepInclude(resolvePiLaunchArgs("--provider openrouter"), rejection);
    assert.deepInclude(resolvePiLaunchArgs("--provider=openrouter --models gpt-6"), rejection);
    assert.isTrue(resolvePiLaunchArgs("--provider openrouter --model=deepseek/v4").ok);
    assert.isTrue(resolvePiLaunchArgs("--model deepseek/v4").ok);
  });
});

describe("materializePiExodusMcpExtension", () => {
  // A pi launch concurrent with the materialize reads the extension file from
  // disk; a truncate-then-write exposes an empty or partial file mid-write and
  // the launch loads a broken extension.
  it.live("never exposes a torn extension file to a concurrent reader", () =>
    Effect.gen(function* () {
      const fs = yield* NodeFS.FileSystem;
      const path = yield* NodePath.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-pi-atomic-" });
      const anomalies: Array<string> = [];
      const stopAfter = 120;
      const writer = yield* Effect.forkChild(
        Effect.gen(function* () {
          for (let index = 0; index < stopAfter; index += 1) {
            yield* fs
              .remove(path.join(directory, "pi-exodus-mcp-extension.ts"), { force: true })
              .pipe(Effect.ignore);
            yield* Effect.all(
              [
                materializePiExodusMcpExtension(directory),
                materializePiExodusMcpExtension(directory),
              ],
              { concurrency: "unbounded" },
            );
          }
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
      );
      const reader = yield* Effect.forkChild(
        Effect.forever(
          Effect.gen(function* () {
            const text = yield* fs
              .readFileString(path.join(directory, "pi-exodus-mcp-extension.ts"))
              .pipe(Effect.option);
            if (Option.isNone(text)) return; // Missing between writes: legitimate.
            // A read that SUCCEEDS must return the full extension: an empty or
            // partial read means the writer truncated the file mid-write.
            if (text.value.length === 0) {
              anomalies.push("empty: truncated mid-write");
            } else if (text.value.length !== PI_EXODUS_MCP_EXTENSION_SOURCE.length) {
              anomalies.push(
                `partial: ${text.value.length} of ${PI_EXODUS_MCP_EXTENSION_SOURCE.length} chars`,
              );
            }
          }),
        ),
      );
      yield* Fiber.join(writer);
      yield* Fiber.interrupt(reader);
      expect(anomalies).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("protected cross-platform tool ceiling admission", () => {
  const businessTools = [
    "tool_search",
    ...[
      "exodus_history_search",
      "exodus_history_read",
      "exodus_history_context",
      "exodus_events_search",
      "exodus_events_read",
      "update_self_agreement",
      "update_self_habits",
      "exodus_create_bots",
      "exodus_list_bot_models",
      "exodus_skill_file",
      "exodus_mcp_tools",
      "exodus_mcp_call",
      "exodus_thread_read",
      "exodus_hosts_list",
      "exodus_start_worker",
      "exodus_extensions",
      "exodus_remote_workspace_read",
      "exodus_organize_documents",
      "exodus_matters",
      "exodus_continue_context",
      "exodus_follow_public_feed",
      "exodus_environment_read",
      "exodus_environment_links",
      "exodus_environment_link",
      "exodus_environment_unlink",
      "exodus_environment_preferences_update",
      "exodus_automation_propose",
      "exodus_workflow_propose",
      "exodus_theme_read",
      "exodus_theme_set",
      "exodus_ui",
      "html_render",
      "html_preview",
      "exodus_pending_request",
      "exodus_room_invite_member",
      "exodus_room_invite_recipients",
      "exodus_room_reply_to_inviter",
      "exodus_attachment_prepare_upload",
      "exodus_attachment_discard",
      "exodus_thread_send_attachments",
      "send_to_user",
      "request_secret",
      "exodus_submit_output",
      "task_status",
    ].map((name) => "mcp__exodus__" + name),
  ];
  const requestProjectAccessTool = "mcp__exodus__exodus_request_project_access";
  const managedDesktopFileTools = ["read", "ls", "grep", "find", "write", "edit"] as const;
  const managedDesktopShellTools = ["bash", "powershell"] as const;
  const blockedDesktopLocalTools = [
    "custom_local",
    "mcp__exodus__delegate_task",
    "mcp__codegraph__codegraph_explore",
    "mcp__exodus__tool_search",
    "mcp__exodus__exodus_unknown",
    "mcp__exodus__pull_request_read",
    "mcp__exodus__preview_evaluate",
    "mcp__exodus__exodus_project_read",
  ] as const;
  const localTools = [
    ...managedDesktopFileTools,
    ...managedDesktopShellTools,
    ...blockedDesktopLocalTools,
  ] as const;

  it.each(["grep", "find"])(
    "keeps managed %s offline and independent of user search settings",
    (tool) => {
      const input = {
        launchArgs: [],
        environment: { RIPGREP_CONFIG_PATH: "/fixture/rg.conf" },
        mcpSession,
        extensionPath: "bridge.ts",
        requireTransportGuard: true,
        toolCeiling: { allowedToolIds: [tool] },
      };
      for (const platform of ["linux", "win32", "darwin"] as const) {
        const launch = buildPiRpcLaunch(input, platform);
        expect(launch.args).toContain("--offline");
        expect(launch.env.RIPGREP_CONFIG_PATH).toBeUndefined();
        const read = buildPiRpcLaunch(
          { ...input, toolCeiling: { allowedToolIds: ["read"] } },
          platform,
        );
        expect(read.args).not.toContain("--offline");
      }
    },
  );

  const launchedTools = (args: ReadonlyArray<string>): string[] => {
    const index = args.indexOf("--tools");
    if (index === -1) return [];
    const value = args[index + 1];
    return value ? value.split(",") : [];
  };

  it("keeps frozen business tools, tool_search, managed file tools, and only explicitly frozen shell tools on simulated Windows and macOS", () => {
    const baseInput = {
      launchArgs: [],
      environment: {},
      mcpSession,
      extensionPath: "bridge.ts",
      requireAuthorizedContext: true,
      requireTransportGuard: true,
      toolCeiling: {
        allowedToolIds: [...businessTools, ...managedDesktopFileTools, ...blockedDesktopLocalTools],
      },
    };

    const linuxLaunch = buildPiRpcLaunch(
      { ...baseInput, toolCeiling: { allowedToolIds: [...businessTools, ...localTools] } },
      "linux",
    );
    assert.sameMembers(JSON.parse(linuxLaunch.env[EXODUS_PI_TOOL_CEILING_ENV]!) as string[], [
      ...businessTools,
      ...localTools,
    ]);
    assert.sameMembers(launchedTools(linuxLaunch.args), [...businessTools, ...localTools]);

    for (const [platform, defaultShell, otherShell] of [
      ["win32", "powershell", "bash"],
      ["darwin", "bash", "powershell"],
    ] as const) {
      const noShellLaunch = buildPiRpcLaunch(baseInput, platform);
      const noShellCeiling = JSON.parse(noShellLaunch.env[EXODUS_PI_TOOL_CEILING_ENV]!) as string[];
      const noShellCli = launchedTools(noShellLaunch.args);

      assert.sameMembers(noShellCeiling, [...businessTools, ...managedDesktopFileTools]);
      assert.sameMembers(noShellCli, [...businessTools, ...managedDesktopFileTools]);
      expect(noShellLaunch.args).toContain("--no-builtin-tools");
      expect(noShellLaunch.args).toContain("--no-extensions");
      expect(noShellLaunch.args).toContain("--no-mcp");
      expect(noShellLaunch.args).toContain("--no-skills");
      expect(noShellLaunch.args).toContain("--no-context-files");
      expect(noShellLaunch.args).toContain("--no-prompt-templates");
      expect(noShellLaunch.args).not.toContain("--no-tools");
      for (const excluded of [...managedDesktopShellTools, ...blockedDesktopLocalTools]) {
        assert.notInclude(noShellCeiling, excluded);
        assert.notInclude(noShellCli, excluded);
      }

      const withExplicitShell = buildPiRpcLaunch(
        {
          ...baseInput,
          toolCeiling: {
            allowedToolIds: [
              ...businessTools,
              ...managedDesktopFileTools,
              defaultShell,
              ...blockedDesktopLocalTools,
            ],
          },
        },
        platform,
      );
      const withShellCeiling = JSON.parse(
        withExplicitShell.env[EXODUS_PI_TOOL_CEILING_ENV]!,
      ) as string[];
      const withShellCli = launchedTools(withExplicitShell.args);
      assert.sameMembers(withShellCeiling, [
        ...businessTools,
        ...managedDesktopFileTools,
        defaultShell,
      ]);
      assert.sameMembers(withShellCli, [
        ...businessTools,
        ...managedDesktopFileTools,
        defaultShell,
      ]);
      assert.notInclude(withShellCeiling, otherShell);
      assert.notInclude(withShellCli, otherShell);
      expect(withExplicitShell.args).toContain("--no-builtin-tools");
      expect(withExplicitShell.args).toContain("--no-extensions");
      expect(withExplicitShell.args).toContain("--no-mcp");

      const localOnlyLaunch = buildPiRpcLaunch(
        {
          ...baseInput,
          toolCeiling: {
            allowedToolIds: [...managedDesktopFileTools, defaultShell, ...blockedDesktopLocalTools],
          },
        },
        platform,
      );
      expect(localOnlyLaunch.args).toContain("--no-builtin-tools");
      expect(localOnlyLaunch.args).toContain("--no-extensions");
      expect(localOnlyLaunch.args).toContain("--no-mcp");
      expect(localOnlyLaunch.args).toContain("--exclude-tools");
      expect(localOnlyLaunch.args).not.toContain("--no-tools");
      assert.sameMembers(JSON.parse(localOnlyLaunch.env[EXODUS_PI_TOOL_CEILING_ENV]!) as string[], [
        ...managedDesktopFileTools,
        defaultShell,
      ]);
      assert.sameMembers(launchedTools(localOnlyLaunch.args), [
        ...managedDesktopFileTools,
        defaultShell,
      ]);

      for (const singleTool of [...managedDesktopFileTools, ...managedDesktopShellTools]) {
        const singleLaunch = buildPiRpcLaunch(
          { ...baseInput, toolCeiling: { allowedToolIds: [singleTool] } },
          platform,
        );
        expect(singleLaunch.args).toContain("--no-builtin-tools");
        expect(JSON.parse(singleLaunch.env[EXODUS_PI_TOOL_CEILING_ENV]!)).toEqual([singleTool]);
        expect(launchedTools(singleLaunch.args)).toEqual([singleTool]);
      }

      const shellWithProjectAccess = buildPiRpcLaunch(
        {
          ...baseInput,
          toolCeiling: { allowedToolIds: [defaultShell, requestProjectAccessTool] },
        },
        platform,
      );
      assert.sameMembers(
        JSON.parse(shellWithProjectAccess.env[EXODUS_PI_TOOL_CEILING_ENV]!) as string[],
        [defaultShell, requestProjectAccessTool],
      );

      const projectAccessAlone = buildPiRpcLaunch(
        { ...baseInput, toolCeiling: { allowedToolIds: [requestProjectAccessTool] } },
        platform,
      );
      expect(projectAccessAlone.args).toContain("--no-tools");
      expect(projectAccessAlone.env[EXODUS_PI_TOOL_CEILING_ENV]).toBe("[]");

      const blockedLocalOnlyLaunch = buildPiRpcLaunch(
        { ...baseInput, toolCeiling: { allowedToolIds: [...blockedDesktopLocalTools] } },
        platform,
      );
      expect(blockedLocalOnlyLaunch.args).toContain("--no-builtin-tools");
      expect(blockedLocalOnlyLaunch.args).toContain("--no-tools");
      expect(blockedLocalOnlyLaunch.env[EXODUS_PI_TOOL_CEILING_ENV]).toBe("[]");
      expect(launchedTools(blockedLocalOnlyLaunch.args)).toEqual([]);
    }
  });

  it.each(["linux", "win32", "darwin"] as const)(
    "never expands an empty or omitted frozen tool ceiling on %s",
    (platform) => {
      const emptyLaunch = buildPiRpcLaunch(
        {
          launchArgs: [],
          environment: {},
          mcpSession,
          extensionPath: "bridge.ts",
          requireAuthorizedContext: true,
          requireTransportGuard: true,
          toolCeiling: { allowedToolIds: [] },
        },
        platform,
      );
      expect(emptyLaunch.args).toContain("--no-tools");
      expect(emptyLaunch.env[EXODUS_PI_TOOL_CEILING_ENV]).toBe("[]");
      expect(launchedTools(emptyLaunch.args)).toEqual([]);
      if (platform !== "linux") {
        expect(emptyLaunch.args).toContain("--no-builtin-tools");
        const omittedCeilingLaunch = buildPiRpcLaunch(
          {
            launchArgs: [],
            environment: {},
            mcpSession,
            extensionPath: "bridge.ts",
            requireAuthorizedContext: true,
            requireTransportGuard: true,
          },
          platform,
        );
        expect(omittedCeilingLaunch.args).toContain("--no-builtin-tools");
        expect(omittedCeilingLaunch.args).toContain("--no-tools");
        expect(omittedCeilingLaunch.env[EXODUS_PI_TOOL_CEILING_ENV]).toBe("[]");
        expect(launchedTools(omittedCeilingLaunch.args)).toEqual([]);
      }
    },
  );

  it.each(["win32", "darwin"] as const)(
    "preserves protected launch flags, authorized project access, search-off ceilings, and launch guards on simulated %s",
    (platform) => {
      const directOnly = [
        "mcp__exodus__exodus_history_search",
        "mcp__exodus__exodus_hosts_list",
      ] as const;
      const input = {
        launchArgs: [],
        environment: {},
        mcpSession,
        extensionPath: "bridge.ts",
        requireAuthorizedContext: true,
        requireTransportGuard: true,
        allowedSkills: [
          {
            name: "demo",
            path: "/skills/demo/SKILL.md",
            piPackage: {
              extension: "/skills/demo/index.ts",
              prompts: ["/skills/demo/prompt.md"],
            },
          },
        ],
        toolCeiling: {
          allowedToolIds: [
            ...directOnly,
            requestProjectAccessTool,
            ...managedDesktopFileTools,
            ...blockedDesktopLocalTools,
          ],
        },
      };
      const launch = buildPiRpcLaunch(input, platform);
      expect(launch.args).toContain("--no-extensions");
      expect(launch.args).toContain("--no-mcp");
      expect(launch.args).toContain("--no-builtin-tools");
      expect(launch.args).toContain("--no-skills");
      expect(launch.args).toContain("--no-context-files");
      expect(launch.args).toContain("--no-prompt-templates");
      expect(launch.args).not.toContain("--skill");
      expect(launch.args).not.toContain("--prompt-template");
      expect(launch.args).not.toContain("/skills/demo/index.ts");
      expect(launch.args).not.toContain("--no-tools");
      expect(launch.args.filter((arg) => arg === "--extension")).toHaveLength(1);
      assert.sameMembers(JSON.parse(launch.env[EXODUS_PI_TOOL_CEILING_ENV]!) as string[], [
        ...directOnly,
        requestProjectAccessTool,
        ...managedDesktopFileTools,
      ]);
      assert.sameMembers(launchedTools(launch.args), [
        ...directOnly,
        requestProjectAccessTool,
        ...managedDesktopFileTools,
      ]);
      expect(launch.env[EXODUS_PI_ALLOWED_SKILLS_ENV]).toBe("[]");
      expect(launch.env[EXODUS_PI_REQUIRE_GUARD_ENV]).toBe("1");
      expect(launch.env[EXODUS_PI_REQUIRE_MCP_ENV]).toBe("1");

      const withoutProjectAccess = buildPiRpcLaunch(
        {
          ...input,
          toolCeiling: {
            allowedToolIds: [...directOnly, "read", "ls", ...blockedDesktopLocalTools],
          },
        },
        platform,
      );
      assert.sameMembers(
        JSON.parse(withoutProjectAccess.env[EXODUS_PI_TOOL_CEILING_ENV]!) as string[],
        [...directOnly, "read", "ls"],
      );
      assert.sameMembers(launchedTools(withoutProjectAccess.args), [...directOnly, "read", "ls"]);

      const uiAndBlocked = buildPiRpcLaunch(
        {
          ...input,
          toolCeiling: { allowedToolIds: ["mcp__exodus__exodus_ui", ...blockedDesktopLocalTools] },
        },
        platform,
      );
      expect(uiAndBlocked.env[EXODUS_PI_TOOL_CEILING_ENV]).toBe('["mcp__exodus__exodus_ui"]');
      assert.sameMembers(launchedTools(uiAndBlocked.args), ["mcp__exodus__exodus_ui"]);

      for (const customArgs of [
        ["--offline"],
        ["--extension", "/tmp/extra.ts"],
        ["--tools", "read,write"],
      ]) {
        expect(() => buildPiRpcLaunch({ ...input, launchArgs: customArgs }, platform)).toThrow(
          /default launch arguments/,
        );
      }
      expect(() => buildPiRpcLaunch({ ...input, mcpSession: undefined }, platform)).toThrow(
        /Authorized Pi execution requires/,
      );
      expect(() => buildPiRpcLaunch({ ...input, extensionPath: undefined }, platform)).toThrow(
        /Authorized Pi execution requires/,
      );
    },
  );

  it.each(["win32", "darwin"] as const)(
    "mounts only explicit text skill files on simulated %s while excluding piPackage grants and same-package sub-skills",
    (platform) => {
      const textSkill = {
        id: "managed:text",
        name: "city-guide",
        path:
          platform === "win32"
            ? "C:\\Temp\\exodus-skills\\city-guide.md"
            : "/tmp/exodus-skills/city-guide.md",
      };
      const pkgMain = {
        id: "managed:pkg",
        name: "do-it",
        path:
          platform === "win32"
            ? "C:\\Temp\\exodus-skills\\pi-1\\skills\\do-it\\SKILL.md"
            : "/tmp/exodus-skills/pi-1/skills/do-it/SKILL.md",
        piPackage: {
          extension:
            platform === "win32"
              ? "C:\\Temp\\exodus-skills\\pi-1\\entry.ts"
              : "/tmp/exodus-skills/pi-1/entry.ts",
          prompts: [
            platform === "win32"
              ? "C:\\Temp\\exodus-skills\\pi-1\\prompts\\plan.md"
              : "/tmp/exodus-skills/pi-1/prompts/plan.md",
          ],
        },
      };
      const pkgSub = {
        id: "managed:pkg",
        name: "do-it-plan",
        path:
          platform === "win32"
            ? "C:\\Temp\\exodus-skills\\pi-1\\skills\\do-it-plan\\SKILL.md"
            : "/tmp/exodus-skills/pi-1/skills/do-it-plan/SKILL.md",
      };
      const launch = buildPiRpcLaunch(
        {
          launchArgs: [],
          environment: {},
          mcpSession,
          extensionPath: "bridge.ts",
          requireAuthorizedContext: true,
          requireTransportGuard: true,
          allowedSkills: [pkgMain, pkgSub, textSkill, { name: "dir", path: "/skills/dir" }],
          toolCeiling: { allowedToolIds: ["read", "custom_local"] },
        },
        platform,
      );
      expect(launch.args).toContain("--no-skills");
      expect(launch.args).toContain("--no-extensions");
      expect(launch.args).toContain("--no-mcp");
      expect(launch.args).toContain("--no-builtin-tools");
      expect(launch.args).toContain("--no-context-files");
      expect(launch.args).toContain("--no-prompt-templates");
      expect(launch.args).toContain("--skill");
      expect(launch.args).toContain(textSkill.path);
      expect(launch.args).not.toContain(pkgMain.path);
      expect(launch.args).not.toContain(pkgSub.path);
      expect(launch.args).not.toContain(pkgMain.piPackage.extension);
      expect(launch.args).not.toContain("--prompt-template");
      expect(launch.args.filter((arg) => arg === "--skill")).toHaveLength(1);
      expect(launch.args.filter((arg) => arg === "--extension")).toHaveLength(1);
      expect(JSON.parse(launch.env[EXODUS_PI_ALLOWED_SKILLS_ENV]!)).toEqual([
        { name: textSkill.name, path: textSkill.path },
      ]);
      expect(JSON.parse(launch.env[EXODUS_PI_TOOL_CEILING_ENV]!)).toEqual(["read"]);
    },
  );
});

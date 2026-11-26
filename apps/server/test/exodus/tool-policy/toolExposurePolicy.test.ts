import { ProjectId } from "@exodus/contracts";
import { describe, expect, it } from "@effect/vitest";
import { resolvePiToolCeiling } from "@exodus/provider-pi/server/toolCeiling";

import { ExodusToolkit } from "../../../src/exodus/mcp/tools.ts";
import { AttachmentToolkit } from "../../../src/mcp/toolkits/attachment/tools.ts";
import { DeviceStandardToolkit } from "../../../src/mcp/toolkits/device/tools.ts";
import { EnvironmentToolkit } from "../../../src/mcp/toolkits/environment/tools.ts";
import { HtmlRenderToolkit } from "../../../src/mcp/toolkits/html/tools.ts";
import { IssuesToolkit } from "../../../src/mcp/toolkits/issues/tools.ts";
import { MessageToolkit } from "../../../src/mcp/toolkits/message/tools.ts";
import { OrchestratorToolkit } from "../../../src/mcp/toolkits/orchestrator/tools.ts";
import { PreviewStandardToolkit } from "../../../src/mcp/toolkits/preview/tools.ts";
import { PreviewControlsToolkit } from "../../../src/mcp/toolkits/previewControls/tools.ts";
import { ProjectToolkit } from "../../../src/mcp/toolkits/project/tools.ts";
import { PullRequestsToolkit } from "../../../src/mcp/toolkits/pullRequests/tools.ts";
import { ThemeToolkit } from "../../../src/mcp/toolkits/theme/tools.ts";
import { ThreadToolkit } from "../../../src/mcp/toolkits/thread/tools.ts";
import { ToolSearchToolkit } from "../../../src/mcp/toolkits/toolSearch/tools.ts";
import { WorkflowToolkit } from "../../../src/mcp/toolkits/workflow/tools.ts";
import { WorktreeToolkit } from "../../../src/mcp/toolkits/worktree/tools.ts";
import {
  classifyMcpToolCategory,
  isToolCallableByPolicy,
  isToolListedByPolicy,
  isToolSearchableByPolicy,
  listDirectToolNamesForSession,
  parseMcpToolExposureMode,
  resolvePolicyTier,
  TOOL_SEARCH_NAME,
  type ToolExposureSessionContext,
} from "../../../src/exodus/tool-policy/toolExposurePolicy.ts";

const projectId = ProjectId.make("project:policy-test");

const ALL_REGISTERED_TOOLS = [
  ...Object.keys(ExodusToolkit.tools),
  ...Object.keys(MessageToolkit.tools),
  ...Object.keys(HtmlRenderToolkit.tools),
  "html_preview",
  ...Object.keys(ToolSearchToolkit.tools),
  ...Object.keys(OrchestratorToolkit.tools),
  ...Object.keys(ThreadToolkit.tools),
  ...Object.keys(WorkflowToolkit.tools),
  ...Object.keys(AttachmentToolkit.tools),
  ...Object.keys(ProjectToolkit.tools),
  ...Object.keys(EnvironmentToolkit.tools),
  ...Object.keys(ThemeToolkit.tools),
  ...Object.keys(PreviewControlsToolkit.tools),
  ...Object.keys(WorktreeToolkit.tools),
  ...Object.keys(PullRequestsToolkit.tools),
  ...Object.keys(IssuesToolkit.tools),
  ...Object.keys(PreviewStandardToolkit.tools),
  "preview_snapshot",
  ...Object.keys(DeviceStandardToolkit.tools),
  "device_screenshot",
] as const;

const ALL_MCP_CEILING = resolvePiToolCeiling({
  allowedToolIds: ALL_REGISTERED_TOOLS.map((name) => `mcp__exodus__${name}`),
});

const makeSession = (
  overrides: Partial<ToolExposureSessionContext> = {},
): ToolExposureSessionContext => ({
  kind: "bot_main",
  projectId: null,
  isMainBot: true,
  hasActiveProjectGrant: false,
  deferredToolSearchEnabled: true,
  allowedToolIds: ALL_MCP_CEILING,
  ...overrides,
});

describe("toolExposurePolicy", () => {
  it("explicitly classifies every MCP tool exposed by the server toolkits", () => {
    const unclassified = ALL_REGISTERED_TOOLS.filter(
      (name) => classifyMcpToolCategory(name) === undefined,
    );
    expect(unclassified).toEqual([]);
  });

  it("blocks all repository, PR, issue, worktree, preview, device, and ADE tools on projectless sessions", () => {
    const adeTools = [
      "exodus_project_list",
      "exodus_project_create",
      "exodus_worktree_handoff",
      "exodus_worktree_status",
      "pull_request_read",
      "pull_request_create",
      "list_issues",
      "preview_open",
      "preview_snapshot",
      "device_open",
      "delegate_task",
      "exodus_thread_launch",
      "schedule_task",
      "exodus_workflow",
    ];
    for (const kind of ["bot_main", "room_member", "bot_fork", "ephemeral_worker"] as const) {
      const session = makeSession({
        kind,
        projectId: null,
        hasActiveProjectGrant: true,
        isMainBot: kind === "bot_main",
      });
      for (const tool of adeTools) {
        expect(resolvePolicyTier(session, tool)).toBe("forbidden");
        expect(isToolSearchableByPolicy(session, tool)).toBe(false);
        expect(isToolCallableByPolicy(session, tool)).toBe(false);
        expect(
          isToolListedByPolicy(session, tool, { mode: "deferred", isDeferredLoaded: true }),
        ).toBe(false);
      }
      expect(resolvePolicyTier(session, "unknown_future_tool")).toBe("forbidden");
    }
  });

  it("keeps projectless Main Bot first-turn direct set minimal and gates exodus_create_bots to Main Bot", () => {
    const mainProjectless = makeSession({
      kind: "bot_main",
      projectId: null,
      isMainBot: true,
    });
    expect(resolvePolicyTier(mainProjectless, "update_self_agreement")).toBe("direct");
    expect(resolvePolicyTier(mainProjectless, "update_self_habits")).toBe("direct");
    expect(resolvePolicyTier(mainProjectless, "exodus_create_bots")).toBe("direct");
    expect(resolvePolicyTier(mainProjectless, "send_to_user")).toBe("direct");
    expect(resolvePolicyTier(mainProjectless, "exodus_start_worker")).toBe("deferred");
    expect(resolvePolicyTier(mainProjectless, "html_render")).toBe("deferred");
    expect(resolvePolicyTier(mainProjectless, "html_preview")).toBe("deferred");
    expect(resolvePolicyTier(mainProjectless, "exodus_ui")).toBe("deferred");
    expect(isToolSearchableByPolicy(mainProjectless, "exodus_ui")).toBe(true);
    expect(
      isToolListedByPolicy(mainProjectless, "exodus_ui", {
        mode: "deferred",
        isDeferredLoaded: false,
      }),
    ).toBe(false);
    expect(
      isToolListedByPolicy(mainProjectless, "exodus_ui", {
        mode: "deferred",
        isDeferredLoaded: true,
      }),
    ).toBe(true);

    const listedDeferred = ALL_REGISTERED_TOOLS.filter((tool) =>
      isToolListedByPolicy(mainProjectless, tool, { mode: "deferred", isDeferredLoaded: false }),
    );
    expect(listedDeferred.sort()).toEqual(
      [
        "update_self_agreement",
        "update_self_habits",
        "exodus_create_bots",
        "send_to_user",
        "request_secret",
        "exodus_pending_request",
        "exodus_submit_output",
        TOOL_SEARCH_NAME,
      ].sort(),
    );

    for (const restricted of [
      makeSession({ kind: "bot_main", isMainBot: false }),
      makeSession({ kind: "room_member", isMainBot: true }),
      makeSession({ kind: "bot_fork", isMainBot: true }),
    ]) {
      expect(resolvePolicyTier(restricted, "exodus_create_bots")).toBe("forbidden");
      expect(resolvePolicyTier(restricted, "update_self_agreement")).toBe("direct");
      expect(resolvePolicyTier(restricted, "exodus_start_worker")).toBe("deferred");
    }
  });

  it("moves project ADE tools into deferred catalog only when projectId and grant are both active", () => {
    const grantedMain = makeSession({
      kind: "bot_main",
      projectId,
      hasActiveProjectGrant: true,
      isMainBot: true,
    });
    expect(resolvePolicyTier(grantedMain, "pull_request_list")).toBe("deferred");
    expect(resolvePolicyTier(grantedMain, "exodus_worktree_status")).toBe("deferred");
    expect(resolvePolicyTier(grantedMain, "list_issues")).toBe("deferred");
    expect(resolvePolicyTier(grantedMain, "preview_snapshot")).toBe("deferred");
    expect(resolvePolicyTier(grantedMain, "device_list")).toBe("deferred");
    expect(resolvePolicyTier(grantedMain, "exodus_start_worker")).toBe("deferred");
    expect(resolvePolicyTier(grantedMain, "exodus_ui")).toBe("deferred");
    expect(resolvePolicyTier(grantedMain, "html_render")).toBe("deferred");
    expect(isToolSearchableByPolicy(grantedMain, "exodus_ui")).toBe(true);
    expect(
      isToolListedByPolicy(grantedMain, "exodus_ui", {
        mode: "deferred",
        isDeferredLoaded: false,
      }),
    ).toBe(false);
    expect(
      isToolListedByPolicy(grantedMain, "pull_request_list", {
        mode: "deferred",
        isDeferredLoaded: false,
      }),
    ).toBe(false);
    expect(
      isToolListedByPolicy(grantedMain, "pull_request_list", {
        mode: "deferred",
        isDeferredLoaded: true,
      }),
    ).toBe(true);
    expect(isToolSearchableByPolicy(grantedMain, "pull_request_list")).toBe(true);

    const revokedMain = makeSession({
      kind: "bot_main",
      projectId,
      hasActiveProjectGrant: false,
      isMainBot: true,
    });
    expect(resolvePolicyTier(revokedMain, "pull_request_list")).toBe("forbidden");
    expect(resolvePolicyTier(revokedMain, "exodus_worktree_status")).toBe("forbidden");
    expect(resolvePolicyTier(revokedMain, "exodus_start_worker")).toBe("forbidden");
    expect(isToolSearchableByPolicy(revokedMain, "pull_request_list")).toBe(false);
  });

  it("forbids persona self-writes, exodus_create_bots, and exodus_start_worker for Workers even under wide ceilings", () => {
    const worker = makeSession({
      kind: "ephemeral_worker",
      projectId,
      hasActiveProjectGrant: true,
      isMainBot: false,
      allowedToolIds: ALL_MCP_CEILING,
    });
    for (const forbidden of [
      "update_self_agreement",
      "update_self_habits",
      "exodus_create_bots",
      "exodus_start_worker",
      "send_to_user",
    ]) {
      expect(resolvePolicyTier(worker, forbidden)).toBe("forbidden");
      expect(isToolCallableByPolicy(worker, forbidden)).toBe(false);
      expect(isToolSearchableByPolicy(worker, forbidden)).toBe(false);
    }
    expect(resolvePolicyTier(worker, "exodus_submit_output")).toBe("direct");
    expect(resolvePolicyTier(worker, "pull_request_read")).toBe("deferred");

    const narrowWorker = makeSession({
      kind: "ephemeral_worker",
      projectId,
      hasActiveProjectGrant: true,
      allowedToolIds: resolvePiToolCeiling({ allowedToolIds: ["tool_search", "read"] }),
    });
    expect(resolvePolicyTier(narrowWorker, "pull_request_read")).toBe("forbidden");
    expect(resolvePolicyTier(narrowWorker, "exodus_submit_output")).toBe("forbidden");
  });

  it("exposes ONLY the declared direct set when search is OFF (never dumping deferred ADE tools)", () => {
    const grantedSearchOff = makeSession({
      kind: "bot_main",
      projectId,
      hasActiveProjectGrant: true,
      deferredToolSearchEnabled: false,
    });
    for (const mode of ["default", "direct"] as const) {
      const listed = ALL_REGISTERED_TOOLS.filter((tool) =>
        isToolListedByPolicy(grantedSearchOff, tool, { mode, isDeferredLoaded: false }),
      );
      expect(listed).not.toContain(TOOL_SEARCH_NAME);
      expect(listed).not.toContain("pull_request_list");
      expect(listed).not.toContain("exodus_worktree_handoff");
      expect(listed).not.toContain("exodus_start_worker");
      expect(listed).toEqual([
        "update_self_agreement",
        "update_self_habits",
        "exodus_create_bots",
        "send_to_user",
        "request_secret",
        "exodus_pending_request",
        "exodus_submit_output",
      ]);
    }
    expect(listDirectToolNamesForSession(grantedSearchOff, ALL_REGISTERED_TOOLS)).toEqual([
      "update_self_agreement",
      "update_self_habits",
      "exodus_create_bots",
      "send_to_user",
      "request_secret",
      "exodus_pending_request",
      "exodus_submit_output",
    ]);
  });

  it("supports native_thread progressive exposure while failing closed on failClosed sessions", () => {
    const nativeThread = makeSession({
      kind: "native_thread",
      projectId: null,
      isMainBot: false,
      hasActiveProjectGrant: false,
      allowedToolIds: undefined,
    });
    expect(resolvePolicyTier(nativeThread, "delegate_task")).toBe("direct");
    expect(resolvePolicyTier(nativeThread, "preview_open")).toBe("deferred");
    expect(resolvePolicyTier(nativeThread, "update_self_agreement")).toBe("forbidden");
    expect(resolvePolicyTier(nativeThread, "exodus_create_bots")).toBe("forbidden");
    expect(
      isToolListedByPolicy(nativeThread, "preview_open", {
        mode: "direct",
        isDeferredLoaded: false,
      }),
    ).toBe(false);
    expect(
      isToolListedByPolicy(nativeThread, "preview_open", {
        mode: "default",
        isDeferredLoaded: false,
      }),
    ).toBe(true);

    const closed = makeSession({ failClosed: true });
    expect(resolvePolicyTier(closed, "update_self_agreement")).toBe("forbidden");
    expect(resolvePolicyTier(closed, TOOL_SEARCH_NAME)).toBe("forbidden");
    expect(parseMcpToolExposureMode(["catalog"])).toBe("catalog");
    expect(parseMcpToolExposureMode("direct")).toBe("direct");
    expect(parseMcpToolExposureMode("deferred")).toBe("deferred");
    expect(parseMcpToolExposureMode(undefined)).toBe("default");
  });
});

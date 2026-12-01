import { describe, expect, it } from "vite-plus/test";

import {
  EXODUS_MCP_TOOL_NAMES,
  resolveExodusMcpSummaryAction,
  resolveExodusMcpToolDefinition,
  resolveExodusMcpToolId,
  resolveExodusMcpToolPresentation,
} from "../../../src/orchestration/tools/exodusMcpToolPresentation.ts";

describe("resolveExodusMcpToolPresentation", () => {
  it("recognizes every T3 tool across provider prefixes and completion suffixes", () => {
    for (const tool of EXODUS_MCP_TOOL_NAMES) {
      const presentation = resolveExodusMcpToolPresentation(tool);
      for (const prefix of [
        "mcp__exodus__",
        "Exodus.",
        "exodus.",
        "exodus-direct.",
        "mcp__exodus_direct__",
        "exodus/",
        "exodus:",
        "mcp_exodus_",
        "Exodus ",
        "exodus · ",
      ]) {
        expect(resolveExodusMcpToolPresentation(`${prefix}${tool} completed`), tool).toEqual(
          presentation,
        );
      }
      expect(resolveExodusMcpToolPresentation(`mcp__another-server__${tool}`), tool).toBeNull();
    }
  });

  it("matches OpenCode 2's per-thread server names, whose thread ids hold underscores", () => {
    expect(
      resolveExodusMcpToolPresentation("exodus-thread_opencode2-adapter_delegate_task")
        ?.displayName,
    ).toBe("Delegate a child task");
    expect(
      resolveExodusMcpToolPresentation("exodus-thread_opencode2-adapter_not_a_tool"),
    ).toBeNull();
  });

  it("resolves exodus_ui and history inspection tool identifiers across bare and MCP-prefixed forms", () => {
    expect(resolveExodusMcpToolId("exodus_ui")).toBe("exodus_ui");
    expect(resolveExodusMcpToolId("mcp__exodus__exodus_ui")).toBe("exodus_ui");
    expect(resolveExodusMcpToolId("exodus.exodus_ui")).toBe("exodus_ui");
    expect(resolveExodusMcpToolId("mcp__another-server__exodus_ui")).toBeNull();

    expect(
      resolveExodusMcpToolPresentation("mcp__exodus__exodus_history_search")?.displayName,
    ).toBe("Search conversation history");
    expect(resolveExodusMcpToolPresentation("mcp__exodus__exodus_history_read")?.displayName).toBe(
      "Read conversation history",
    );
    expect(
      resolveExodusMcpToolPresentation("mcp__exodus__exodus_history_context")?.displayName,
    ).toBe("Read history context");
  });
});

describe("resolveExodusMcpToolDefinition", () => {
  it("labels an action tool call as the action it ran", () => {
    expect(
      resolveExodusMcpToolDefinition("mcp__exodus__preview_act", { action: "type" })?.labels,
    ).toEqual(resolveExodusMcpToolDefinition("preview_type")?.labels);
    expect(
      resolveExodusMcpToolDefinition("exodus_thread_transfer", { action: "fork" })?.displayName,
    ).toBe(resolveExodusMcpToolDefinition("exodus_thread_fork")?.displayName);
    expect(resolveExodusMcpToolDefinition("preview_act", { action: "unknown" })?.labels[2]).toBe(
      "Used",
    );
  });
});

describe("resolveExodusMcpSummaryAction", () => {
  it("summarizes an action tool by the action each call ran", () => {
    expect(resolveExodusMcpSummaryAction("mcp__exodus__exodus_queue", { action: "list" })).toBe(
      "queue-list",
    );
    expect(resolveExodusMcpSummaryAction("exodus_queue", { action: "edit" })).toBe("queue-edit");
    expect(resolveExodusMcpSummaryAction("exodus_thread_transfer", { action: "status" })).toBe(
      "thread-transfers",
    );
    expect(resolveExodusMcpSummaryAction("exodus_thread_configure", {})).toBe(
      "thread-configuration",
    );
    expect(resolveExodusMcpSummaryAction("delegate_task", { task: "x" })).toBe("delegate");
  });
});

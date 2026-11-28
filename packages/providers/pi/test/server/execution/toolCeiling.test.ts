import { describe, expect, it } from "@effect/vitest";
import {
  canonicalizeToolId,
  DEFAULT_NO_PROJECT_TOOL_IDS,
  isExodusMcpToolAllowed,
  isToolAllowed,
  resolveToolCeiling,
} from "@exodus/provider-core/server/toolCeiling";

import { buildPiToolFlags } from "../../../src/server/execution/toolCeiling.ts";

describe("Pi tool ceiling", () => {
  it("normalizes bare exodus_* IDs to canonical mcp__exodus__* IDs", () => {
    const allowed = resolveToolCeiling({
      allowedToolIds: ["exodus_thread_read", "mcp__exodus__preview_snapshot"],
    });
    expect([...allowed]).toEqual([
      "mcp__exodus__exodus_thread_read",
      "mcp__exodus__preview_snapshot",
    ]);
    expect(canonicalizeToolId(" mcp__other_tool__preview_snapshot ")).toBe(
      "mcp__other_tool__preview_snapshot",
    );
    expect(isToolAllowed(allowed, "mcp__exodus__exodus_thread_read")).toBe(true);
    expect(isExodusMcpToolAllowed(allowed, "preview_snapshot")).toBe(true);
    expect(isToolAllowed(allowed, "preview_snapshot")).toBe(false);
    expect(buildPiToolFlags(allowed)).toEqual([
      "--tools",
      "mcp__exodus__exodus_thread_read,mcp__exodus__preview_snapshot",
    ]);
  });

  it("uses the explicit scratch default for discovery and excludes MCP and workspace tools", () => {
    const allowed = resolveToolCeiling({ allowedToolIds: DEFAULT_NO_PROJECT_TOOL_IDS });
    expect([...allowed]).toEqual(DEFAULT_NO_PROJECT_TOOL_IDS);
    for (const tool of ["read", "write", "edit", "grep", "find", "ls", "bash", "codemode"]) {
      expect(isToolAllowed(allowed, tool)).toBe(false);
    }
    expect(buildPiToolFlags(allowed)).toEqual([
      "--tools",
      "tool_search",
      "--exclude-tools",
      "mcp__*,list_mcp_resources,list_mcp_resource_templates,read_mcp_resource",
    ]);
    expect(buildPiToolFlags(resolveToolCeiling({ allowedToolIds: [] }))).toEqual(["--no-tools"]);
  });

  it.each(["read,*", "mcp__*", "", "-read"])("rejects CLI selectors as tool IDs (%j)", (id) => {
    expect(() => resolveToolCeiling({ allowedToolIds: [id] })).toThrow(
      "requires exact, non-empty tool IDs",
    );
  });
});

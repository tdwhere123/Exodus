import { describe, expect, it } from "@effect/vitest";
import {
  buildPiToolFlags,
  canonicalizeToolId,
  DEFAULT_NO_PROJECT_TOOL_IDS,
  isToolAllowed,
  resolvePiToolCeiling,
} from "./toolCeiling.ts";

describe("Pi tool ceiling", () => {
  it("treats the native and public T3 MCP names as one ID", () => {
    const allowed = resolvePiToolCeiling({
      allowedToolIds: ["mcp__t3_code__preview_snapshot", "mcp__t3-code__preview_snapshot"],
    });
    expect([...allowed]).toEqual(["mcp__t3-code__preview_snapshot"]);
    expect(canonicalizeToolId(" mcp__other_tool__preview_snapshot ")).toBe(
      "mcp__other_tool__preview_snapshot",
    );
    expect(isToolAllowed(allowed, "mcp__t3_code__preview_snapshot")).toBe(true);
    expect(isToolAllowed(allowed, "preview_snapshot")).toBe(false);
    expect(buildPiToolFlags(allowed)).toEqual([
      "--tools",
      "mcp__t3-code__preview_snapshot,mcp__t3_code__preview_snapshot",
    ]);
  });

  it("uses the explicit scratch default for discovery and excludes MCP and workspace tools", () => {
    const allowed = resolvePiToolCeiling({ allowedToolIds: DEFAULT_NO_PROJECT_TOOL_IDS });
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
    expect(buildPiToolFlags(resolvePiToolCeiling({ allowedToolIds: [] }))).toEqual(["--no-tools"]);
  });

  it.each(["read,*", "mcp__*", "", "-read"])("rejects CLI selectors as tool IDs (%j)", (id) => {
    expect(() => resolvePiToolCeiling({ allowedToolIds: [id] })).toThrow(
      "requires exact, non-empty tool IDs",
    );
  });
});

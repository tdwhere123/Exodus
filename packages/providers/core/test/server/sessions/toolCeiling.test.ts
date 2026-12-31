import { describe, expect, it } from "@effect/vitest";

import {
  canonicalizeToolId,
  DEFAULT_NO_PROJECT_TOOL_IDS,
  HOST_TOOL_GROUPS,
  isExodusMcpToolAllowed,
  isToolAllowed,
  resolveToolCeiling,
} from "../../../src/server/sessions/toolCeiling.ts";

describe("provider-core tool ceiling", () => {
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
  });

  it("keeps DEFAULT_NO_PROJECT_TOOL_IDS closed to workspace tools", () => {
    const allowed = resolveToolCeiling({ allowedToolIds: DEFAULT_NO_PROJECT_TOOL_IDS });
    expect([...allowed]).toEqual(DEFAULT_NO_PROJECT_TOOL_IDS);
    for (const tool of ["read", "write", "edit", "grep", "find", "ls", "bash", "codemode"]) {
      expect(isToolAllowed(allowed, tool)).toBe(false);
    }
  });

  it("classifies each Host identity once and makes only project access conditional on managed files", () => {
    const groups = Object.values(HOST_TOOL_GROUPS);
    const names = groups.flatMap((group) => [...group.names]);
    expect(new Set(names).size).toBe(names.length);
    expect(
      groups
        .filter((group) => group.desktop === "managed-files")
        .flatMap((group) => [...group.names]),
    ).toEqual(["exodus_request_project_access"]);
  });

  it.each(["read,*", "mcp__*", "", "-read"])("rejects selector patterns as tool IDs (%j)", (id) => {
    expect(() => resolveToolCeiling({ allowedToolIds: [id] })).toThrow(
      "requires exact, non-empty tool IDs",
    );
  });
});

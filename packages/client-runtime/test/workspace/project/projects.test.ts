import { describe, expect, it } from "vite-plus/test";

import { findProjectByPath } from "../../../src/workspace/project/projects.ts";

describe("findProjectByPath", () => {
  it("matches projects by normalized workspace root", () => {
    const project = { workspaceRoot: "/workspace/alpha/" };

    expect(findProjectByPath([project], "/workspace/alpha")).toBe(project);
    expect(findProjectByPath([project], "/workspace/beta")).toBeUndefined();
  });
});

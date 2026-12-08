import { assert, describe, it } from "@effect/vitest";

import { shouldAbandonLaunchWorkspace } from "../../../../../src/execution/engine/threads/launch/threadLaunchWorkspaceAbandon.ts";

describe("launch workspace abandon", () => {
  it("removes a claimed worktree cancelled before prepared-run.release", () => {
    assert.isTrue(
      shouldAbandonLaunchWorkspace(
        true,
        { createdWorktreePath: "/tmp/wt", workspaceReleased: false, workspaceRecorded: true },
        true,
      ),
    );
  });

  it("leaves the worktree after prepared-run.release", () => {
    assert.isFalse(
      shouldAbandonLaunchWorkspace(
        true,
        { createdWorktreePath: "/tmp/wt", workspaceReleased: true, workspaceRecorded: true },
        true,
      ),
    );
  });

  it("still abandons when metadata never recorded", () => {
    assert.isTrue(
      shouldAbandonLaunchWorkspace(
        true,
        { createdWorktreePath: "/tmp/wt", workspaceReleased: true, workspaceRecorded: false },
        false,
      ),
    );
  });
});

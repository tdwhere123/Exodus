import { assert, it, describe } from "@effect/vitest";

import { parseGitCheckoutProgressLine } from "../../../../../../src/workspace/source-control/git/driver/GitVcsDriverCore.ts";

describe("parseGitCheckoutProgressLine", () => {
  it("parses checkout progress lines from git's stderr", () => {
    assert.deepStrictEqual(parseGitCheckoutProgressLine("Updating files:  78% (2104/2700)"), {
      percent: 78,
      completed: 2104,
      total: 2700,
    });
    assert.deepStrictEqual(
      parseGitCheckoutProgressLine("Updating files: 100% (2700/2700), done."),
      { percent: 100, completed: 2700, total: 2700 },
    );
    assert.strictEqual(parseGitCheckoutProgressLine("Preparing worktree (new branch 'x')"), null);
  });
});

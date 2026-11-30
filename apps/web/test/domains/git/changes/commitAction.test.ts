import { describe, expect, it } from "vite-plus/test";

import { resolveCommitPrimaryAction } from "~/domains/git/changes/commitAction";

describe("resolveCommitPrimaryAction", () => {
  it("uses Commit when staged changes exist", () => {
    expect(
      resolveCommitPrimaryAction({
        stagedCount: 2,
        unstagedCount: 3,
        message: "Refine diff header spacing",
        amend: false,
      }),
    ).toEqual({
      kind: "commit",
      label: "Commit",
      disabled: false,
      stageAllBeforeCommit: false,
      amend: false,
    });
  });

  it("uses Stage All & Commit when nothing is staged but unstaged changes exist", () => {
    expect(
      resolveCommitPrimaryAction({
        stagedCount: 0,
        unstagedCount: 4,
        message: "Add commit lane layout",
        amend: false,
      }),
    ).toEqual({
      kind: "stage_all_and_commit",
      label: "Stage All & Commit",
      disabled: false,
      stageAllBeforeCommit: true,
      amend: false,
    });
  });

  it("uses Amend Commit when amend mode is active", () => {
    expect(
      resolveCommitPrimaryAction({
        stagedCount: 0,
        unstagedCount: 2,
        message: "Tighten commit subject",
        amend: true,
      }),
    ).toEqual({
      kind: "amend",
      label: "Amend Commit",
      disabled: false,
      stageAllBeforeCommit: false,
      amend: true,
    });
  });

  it("allows amending staged changes even without editing the message, but blocks an empty no-op", () => {
    expect(
      resolveCommitPrimaryAction({
        stagedCount: 1,
        unstagedCount: 0,
        message: "   ",
        amend: true,
      }).disabled,
    ).toBe(false);

    expect(
      resolveCommitPrimaryAction({
        stagedCount: 0,
        unstagedCount: 1,
        message: "   ",
        amend: true,
      }).disabled,
    ).toBe(true);
  });

  it("disables commit actions when message is empty, conflicts exist, clean tree, or already committing", () => {
    expect(
      resolveCommitPrimaryAction({
        stagedCount: 2,
        unstagedCount: 0,
        message: "   ",
        amend: false,
      }).disabled,
    ).toBe(true);

    expect(
      resolveCommitPrimaryAction({
        stagedCount: 2,
        unstagedCount: 0,
        message: "Resolve merge",
        amend: false,
        hasConflicts: true,
      }).disabled,
    ).toBe(true);

    expect(
      resolveCommitPrimaryAction({
        stagedCount: 0,
        unstagedCount: 0,
        message: "Clean repository",
        amend: false,
      }).disabled,
    ).toBe(true);

    expect(
      resolveCommitPrimaryAction({
        stagedCount: 1,
        unstagedCount: 0,
        message: "In flight",
        amend: false,
        isCommitting: true,
      }).disabled,
    ).toBe(true);
  });
});

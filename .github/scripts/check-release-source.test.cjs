const test = require("node:test");
const assert = require("node:assert/strict");
const { assertCommitOnDefaultBranch, assertReleaseSource } = require("./check-release-source.cjs");

const makeContext = (overrides = {}) => ({
  eventName: "workflow_dispatch",
  ref: "refs/heads/main",
  sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  repo: { owner: "tdwhere123", repo: "Exodus" },
  payload: { repository: { default_branch: "main" } },
  ...overrides,
});

const makeGithub = (status = "identical") => ({
  rest: {
    repos: {
      compareCommitsWithBasehead: async () => ({ data: { status } }),
    },
  },
});

test("allows stable dispatch on default branch", async () => {
  await assertReleaseSource({
    github: makeGithub("identical"),
    context: makeContext(),
    releaseChannel: "stable",
  });
});

test("rejects stable dispatch from a non-default branch", async () => {
  await assert.rejects(
    assertReleaseSource({
      github: makeGithub("identical"),
      context: makeContext({ ref: "refs/heads/feature/test" }),
      releaseChannel: "stable",
    }),
    /must be dispatched from main/,
  );
});

test("allows preview dispatch from any branch without checking default branch", async () => {
  await assertReleaseSource({
    github: makeGithub("diverged"),
    context: makeContext({ ref: "refs/heads/feature/test" }),
    releaseChannel: "preview",
  });
});

test("rejects unsupported release channels such as nightly", async () => {
  await assert.rejects(
    assertReleaseSource({
      github: makeGithub("identical"),
      context: makeContext(),
      releaseChannel: "nightly",
    }),
    /Unsupported release channel/,
  );
});

test("rejects commits not contained in the default branch", async () => {
  await assert.rejects(
    assertCommitOnDefaultBranch({
      github: makeGithub("diverged"),
      context: makeContext(),
      sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    }),
    /not contained in main/,
  );
});

import { describe, expect, it } from "@effect/vitest";
import * as Option from "effect/Option";
import * as GitManager from "../../../../../../src/workspace/source-control/git/workflows/GitManager.ts";

describe("GitManager pull-request branch identity", () => {
  it.each([
    [
      "https://github.example.com/team/repository/pull/42?tab=files",
      "github.example.com/team/repository",
    ],
    [
      "https://gitlab.example.com/group/subgroup/repository/-/merge_requests/42",
      "gitlab.example.com/group/subgroup/repository",
    ],
    ["https://bitbucket.org/team/repository/pull-requests/42", "bitbucket.org/team/repository"],
    ["https://codeberg.org/team/repository/pulls/42", "codeberg.org/team/repository"],
    [
      "http://code.example:3000/forgejo/team/repository/pulls/42/files",
      "code.example/forgejo/team/repository",
    ],
    [
      "https://dev.azure.com/org/project/_git/repository/pullrequest/42",
      "dev.azure.com/org/project/_git/repository",
    ],
    [
      "https://org.visualstudio.com/project/_git/repository/pullrequest/42",
      "org.visualstudio.com/project/_git/repository",
    ],
    [
      "https://gitlab.example/group/pull/123/repository/-/merge_requests/42",
      "gitlab.example/group/pull/123/repository",
    ],
    ["https://github.example.com/team/repository/issues/42", null],
  ] as const)("reads the repository from the returned PR URL %s", (url, expected) => {
    expect(GitManager.pullRequestRepositoryKey(url)).toBe(expected);
  });

  it("matches a host's mounted heads without confusing forks sharing a branch", () => {
    // A host that serves repositories below a mount names them without it.
    const repositoryNameFromRemoteUrl = (url: string) =>
      url.replace(/^https:\/\/[^/]+\/forgejo\//u, "").replace(/\.git$/u, "");
    for (const owner of ["maria", "reviewer"]) {
      const pr = {
        number: 42,
        title: "Greeting",
        url: "https://forgejo.example/forgejo/maria/project/pulls/42",
        baseRefName: "main",
        headRefName: "greeting",
        state: "open" as const,
        isDraft: false,
        closedAt: null,
        mergedAt: null,
        updatedAt: Option.none(),
        isCrossRepository: owner !== "maria",
        headRepositoryNameWithOwner: `${owner}/project`,
        headRepositoryOwnerLogin: owner,
      };
      const repository = GitManager.parseRepositoryNameWithOwnerFromRemoteUrl(
        `https://forgejo.example/forgejo/${owner}/project.git`,
        { repositoryNameFromRemoteUrl },
      );
      expect(repository).toBe(`${owner}/project`);
      const context = {
        headBranch: "greeting",
        headRepositoryNameWithOwner: repository,
        headRepositoryOwnerLogin: repository?.split("/")[0] ?? null,
        isCrossRepository: owner !== "maria",
      };
      expect(GitManager.matchesBranchHeadContext(pr, context)).toBe(true);
      expect(
        GitManager.matchesBranchHeadContext(pr, {
          ...context,
          headRepositoryNameWithOwner: "other/project",
          headRepositoryOwnerLogin: "other",
        }),
      ).toBe(false);
    }
    expect(
      GitManager.parseRepositoryNameWithOwnerFromRemoteUrl(
        "https://gitlab.example/group/maria/project.git",
        {},
      ),
    ).toBe("group/maria/project");
  });

  it("rejects same-repo PR metadata when matching a cross-repo head context", () => {
    const headContext = {
      headBranch: "statemachine",
      headRepositoryNameWithOwner: "pingdotgg/codething-mvp",
      headRepositoryOwnerLogin: "pingdotgg",
      isCrossRepository: true,
    };

    expect(
      GitManager.matchesBranchHeadContext(
        {
          number: 41,
          title: "Same-repo PR",
          url: "https://github.com/pingdotgg/codething-mvp/pull/41",
          baseRefName: "main",
          headRefName: "statemachine",
          state: "open",
          updatedAt: Option.none(),
          isCrossRepository: false,
          headRepositoryNameWithOwner: "pingdotgg/codething-mvp",
          headRepositoryOwnerLogin: "pingdotgg",
        },
        headContext,
      ),
    ).toBe(false);

    expect(
      GitManager.matchesBranchHeadContext(
        {
          number: 142,
          title: "Fork PR",
          url: "https://github.com/pingdotgg/codething-mvp/pull/142",
          baseRefName: "main",
          headRefName: "statemachine",
          state: "open",
          updatedAt: Option.none(),
          isCrossRepository: true,
          headRepositoryNameWithOwner: "pingdotgg/codething-mvp",
          headRepositoryOwnerLogin: "pingdotgg",
        },
        headContext,
      ),
    ).toBe(true);
  });

  it("accepts fork PR metadata when origin is the fork checkout remote", () => {
    const headContext = {
      headBranch: "t3code/git-audit-stability",
      headRepositoryNameWithOwner: "justsomelegs/t3code",
      headRepositoryOwnerLogin: "justsomelegs",
      isCrossRepository: false,
    };

    expect(
      GitManager.matchesBranchHeadContext(
        {
          number: 2284,
          title: "Improve branch mismatch warnings",
          url: "https://github.com/pingdotgg/t3code/pull/2284",
          baseRefName: "main",
          headRefName: "t3code/git-audit-stability",
          state: "open",
          updatedAt: Option.none(),
          isCrossRepository: true,
          headRepositoryNameWithOwner: "justsomelegs/t3code",
          headRepositoryOwnerLogin: "justsomelegs",
        },
        headContext,
      ),
    ).toBe(true);
  });
});

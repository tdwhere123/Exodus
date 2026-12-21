import * as Effect from "effect/Effect";
import { normalizeGitRemoteUrl } from "@exodus/shared/git";
import { isSshRemoteUrl } from "@exodus/shared/sourceControl";
import {
  gitHubApiHostForRemote,
  parseFetchRemotes,
  parsePullRequestReference,
} from "./gitHubRepositoryResolution.ts";
import * as SourceControlProvider from "@exodus/source-control-core/server/SourceControlProvider";
import { failure, type ForgeClient, type RepositoryReads } from "./gitHubForgeClient.ts";

export function pullRequestCheckoutBranchName(input: {
  readonly headRefName: string;
  readonly headOwner: string | null;
  readonly isCrossRepository: boolean;
  readonly defaultBranch: string | null;
}): string {
  return input.isCrossRepository &&
    input.headOwner !== null &&
    input.defaultBranch !== null &&
    input.headRefName === input.defaultBranch
    ? `${input.headOwner}/${input.headRefName}`
    : input.headRefName;
}

// Keep paths, argv and stderr in cause; expose only a fixed checkout error to clients.
const gitFailure = (cause: unknown) =>
  failure("The pull request could not be checked out with git.", cause);

function makeCheckoutGitCommand({ git }: ForgeClient) {
  return (cwd: string, operation: string, args: ReadonlyArray<string>) =>
    git.execute({
      operation: `GitHubSourceControlProvider.checkoutPullRequest.${operation}`,
      cwd,
      args,
    });
}

const syncBranch = Effect.fn("GitHubSourceControlProvider.syncBranch")(function* (
  git: ForgeClient["git"],
  runGit: ReturnType<typeof makeCheckoutGitCommand>,
  input: { readonly cwd: string; readonly force?: boolean },
  exists: boolean,
  localBranch: string,
  target: { ref: string; upstream: { remoteName: string; remoteBranch: string } | null },
) {
  if (!exists) {
    yield* git.createBranch({ cwd: input.cwd, branch: localBranch, startPoint: target.ref });
  }
  yield* Effect.scoped(git.switchRef({ cwd: input.cwd, refName: localBranch }));
  if (exists) {
    yield* runGit(
      input.cwd,
      "sync",
      input.force === true
        ? ["reset", "--hard", "--quiet", target.ref]
        : ["merge", "--ff-only", "--quiet", target.ref],
    );
  }
  // Set tracking after sync succeeds so a failed checkout preserves the existing upstream.
  if (target.upstream !== null) {
    yield* git.setBranchUpstream({ cwd: input.cwd, branch: localBranch, ...target.upstream });
  }
});

export function makePullRequestCheckout(context: ForgeClient & RepositoryReads) {
  const { git, gitRead, resolveRepository, readPullRequest, readRepository } = context;
  const runGit = makeCheckoutGitCommand(context);
  const readOriginUrl = (cwd: string) =>
    runGit(cwd, "readOriginUrl", ["config", "--get-all", "remote.origin.url"]).pipe(
      Effect.map((result) => result.stdout.split("\n", 1)[0]?.trim() || null),
      Effect.orElseSucceed(() => null),
    );
  return Effect.fn("GitHubSourceControlProvider.checkoutPullRequest")(function* (input: {
    readonly cwd: string;
    readonly reference: string;
    readonly force?: boolean;
    readonly context?: SourceControlProvider.SourceControlProviderContext;
  }) {
    const reference = parsePullRequestReference(input.reference);
    const pullRequest = yield* readPullRequest(input);
    const base = reference.kind === "url" ? reference.locator : yield* resolveRepository(input);
    const baseNameWithOwner = `${base.owner}/${base.name}`.toLowerCase();
    const headNameWithOwner = pullRequest.headRepositoryNameWithOwner ?? null;
    const isCrossRepository =
      pullRequest.isCrossRepository ??
      (headNameWithOwner !== null && headNameWithOwner.toLowerCase() !== baseNameWithOwner);
    const headOwner =
      pullRequest.headRepositoryOwnerLogin ?? headNameWithOwner?.split("/")[0] ?? null;

    const remotes = yield* gitRead(input.cwd, ["remote", "-v"]).pipe(
      Effect.map((result) => (result.exitCode === 0 ? result.stdout : "")),
      Effect.mapError(gitFailure),
    );
    const remoteFor = (nameWithOwner: string) =>
      parseFetchRemotes(remotes).find(
        (remote) =>
          (gitHubApiHostForRemote(remote.url) ??
            normalizeGitRemoteUrl(remote.url).split("/")[0]) === base.host &&
          normalizeGitRemoteUrl(remote.url).split("/").slice(1).join("/") ===
            nameWithOwner.toLowerCase(),
      )?.name ?? null;
    const baseRemote = Effect.suspend(() => {
      const known = remoteFor(baseNameWithOwner);
      return known === null ? git.resolvePrimaryRemoteName(input.cwd) : Effect.succeed(known);
    });
    // Avoid resetting the default branch; prefix colliding forks and fail if it is unknown.
    const defaultBranch = isCrossRepository
      ? yield* readRepository(base).pipe(
          Effect.map((repository) => repository.default_branch ?? null),
        )
      : null;
    const localBranch = pullRequestCheckoutBranchName({
      headRefName: pullRequest.headRefName,
      headOwner,
      isCrossRepository,
      defaultBranch,
    });

    const headRemote = Effect.gen(function* () {
      if (!isCrossRepository) return yield* baseRemote;
      if (headNameWithOwner === null) return yield* failure("The fork is gone.");
      const known = remoteFor(headNameWithOwner);
      if (known !== null) return known;
      const [owner, name] = headNameWithOwner.split("/");
      const fork = yield* readRepository({ host: base.host, owner: owner!, name: name! });
      // Git fetches from a remote's first URL; `config --get` returns the last of several, and
      // `git remote -v` applies `insteadOf` rewrites.
      const originUrl = yield* readOriginUrl(input.cwd);
      return yield* git.ensureRemote({
        cwd: input.cwd,
        preferredName: headOwner ?? "fork",
        url: originUrl !== null && isSshRemoteUrl(originUrl) ? fork.ssh_url : fork.html_url,
      });
    });

    const exists = (yield* git
      .listLocalBranchNames(input.cwd)
      .pipe(Effect.mapError(gitFailure))).includes(localBranch);

    const target = yield* Effect.gen(function* () {
      const remoteName = yield* headRemote;
      yield* git.fetchRemoteTrackingBranch({
        cwd: input.cwd,
        remoteName,
        remoteBranch: pullRequest.headRefName,
      });
      return {
        ref: `refs/remotes/${remoteName}/${pullRequest.headRefName}`,
        upstream: { remoteName, remoteBranch: pullRequest.headRefName },
      };
    }).pipe(
      Effect.catch(() =>
        Effect.gen(function* () {
          yield* runGit(input.cwd, "fetchPullRef", [
            "fetch",
            "--quiet",
            "--no-tags",
            "--",
            yield* baseRemote,
            `refs/pull/${pullRequest.number}/head`,
          ]);
          const { commitSha } = yield* git.resolveCommit({
            cwd: input.cwd,
            revision: "FETCH_HEAD",
          });
          return { ref: commitSha, upstream: null };
        }),
      ),
      Effect.mapError(gitFailure),
    );

    yield* syncBranch(git, runGit, input, exists, localBranch, target).pipe(
      Effect.mapError(gitFailure),
    );
  });
}

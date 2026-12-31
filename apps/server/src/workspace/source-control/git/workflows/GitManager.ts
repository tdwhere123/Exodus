import * as ByteSize from "effect/ByteSize";
import * as Config from "effect/Config";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { GitManagerError } from "@exodus/contracts/workspace";
import { type ExecutionTurnItem } from "@exodus/contracts/execution";
import type { ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import {
  hasProjectSettingsOverrides,
  resolveProjectSettings,
} from "@exodus/shared/projectSettings";
import { UNKNOWN_SOURCE_CONTROL_CLIENT } from "@exodus/source-control-core/shared/definition";
import { sourceControlDefinitions } from "../../forge/sourceControlDefinitions.ts";
import {
  historicalMessage,
  renderHistory,
  selectHistory,
} from "@exodus/provider-core/server/handoffBudget";
import { WorkspaceTextGeneration } from "../../forge/workspaceTextGeneration.ts";
import type { TextGenerationPolicy } from "@exodus/provider-core/server/textGenerationPolicy";

export const conventionalCommitsTextGenerationPolicy: TextGenerationPolicy = {
  kind: "conventional_commits",
  commitInstructions:
    "Use Conventional Commits when generating commit subjects. Prefer the narrowest accurate type and include a scope only when it is obvious from the diff. Start the description after the colon with a lowercase word, never a proper noun or acronym, because commitlint rejects a capitalized description.",
  changeRequestInstructions:
    "Keep the change request title concise. When the listed commits use Conventional Commits, write the title as a Conventional Commit subject too, for example 'feat(web): add a recorder', with the narrowest accurate type, a scope only when obvious, and a lowercase description. Otherwise do not force Conventional Commit syntax into the title.",
  inferRepositoryConventions: false,
};

const repositoryConventionsTextGenerationPolicy: TextGenerationPolicy = {
  kind: "repo_conventions",
  commitInstructions:
    "Follow the repository's established commit message style when examples are available.",
  changeRequestInstructions:
    "Follow the repository's established change request title and body style when examples are available.",
  inferRepositoryConventions: true,
};

const customTextGenerationPolicy = (
  overrides: Omit<Partial<TextGenerationPolicy>, "kind">,
): TextGenerationPolicy => ({
  kind: "custom",
  inferRepositoryConventions: false,
  ...overrides,
});
import { WorkspaceThreadRecords } from "../../../project/store/workspaceThreadPorts.ts";
import * as ProjectStore from "../../../project/store/ProjectStore.ts";
import * as RuntimePolicy from "../../../project/store/WorkspaceRuntimePolicy.ts";
import * as ProjectSetupScriptRunner from "../../../project/worktrees/ProjectSetupScriptRunner.ts";
import * as PullRequestService from "../../pull-request/core/PullRequestService.ts";
import * as ServerSettings from "../../../../host/settings/serverSettings.ts";
import * as GitVcsDriver from "../driver/GitVcsDriver.ts";
import * as SourceControlProviderRegistry from "../../forge/SourceControlProviderRegistry.ts";
import { makeGitManagerPullRequestBranch } from "./manager/GitManagerPullRequestBranch.ts";
import { makeGitManagerRemote } from "./manager/GitManagerRemote.ts";
import { makeGitManagerStatus, makePrLookupGitReads } from "./manager/GitManagerStatus.ts";
import { makeGitManagerStatusLookup } from "./manager/GitManagerStatusLookup.ts";
import * as VcsStatusAuthority from "../status/VcsStatusAuthority.ts";
import { makeGitManagerPreparePullRequestThread } from "./manager/GitManagerPreparePullRequestThread.ts";
import { makeGitManagerStackedPullRequest } from "./manager/GitManagerStackedPullRequest.ts";
import {
  limitContext,
  makeGitManagerStackedActions,
  type SourceControlTextGenerationSettings,
} from "./manager/GitManagerStackedActions.ts";
import { GitManager } from "./GitManagerContract.ts";

export {
  pullRequestRepositoryKey,
  parseRepositoryNameWithOwnerFromRemoteUrl,
  matchesBranchHeadContext,
} from "./manager/GitManagerPullRequestBranch.ts";
export {
  GitManager,
  type GitActionProgressReporter,
  type GitRunStackedActionOptions,
  type GitLocalStatusOptions,
  type GitRemoteStatusOptions,
  type GitBranchPullRequest,
} from "./GitManagerContract.ts";
export type { GitCreatePullRequestResult } from "./draftOpenedPullRequest.ts";

const PR_THREAD_CONTEXT_BYTES = 16_000;
const PR_THREAD_COMMAND_OUTPUT_CHARS = 2_000;

// Preserve command evidence when selectHistory drops oversized items; test verdicts are at the tail.
function limitCommandOutput(item: ExecutionTurnItem): ExecutionTurnItem {
  if (item.type !== "command_execution" || item.output === undefined) return item;
  if (item.output.length <= PR_THREAD_COMMAND_OUTPUT_CHARS) return item;
  return { ...item, output: `[truncated]\n${item.output.slice(-PR_THREAD_COMMAND_OUTPUT_CHARS)}` };
}

export const make = Effect.gen(function* () {
  const gitCore = yield* GitVcsDriver.GitVcsDriver;
  const sourceControlProviders = yield* SourceControlProviderRegistry.SourceControlProviderRegistry;
  const textGeneration = yield* WorkspaceTextGeneration;
  const projectSetupScriptRunner = yield* ProjectSetupScriptRunner.ProjectSetupScriptRunner;
  const random = yield* SecureRandom.SecureRandom;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const sourceControlProvider = (cwd: string) => sourceControlProviders.resolve({ cwd });
  // Git fetches from a remote's first URL; `config --get` returns the last of several.
  const readRemoteUrl = (cwd: string, remoteName: string) =>
    gitCore
      .execute({
        operation: "GitManager.readRemoteUrl",
        cwd,
        args: ["config", "--get-all", `remote.${remoteName}.url`],
        allowNonZeroExit: true,
      })
      .pipe(Effect.map((result) => result.stdout.split("\n", 1)[0]?.trim() || null));
  const changeRequestTermsFor = Effect.fn("GitManager.changeRequestTermsFor")(function* (
    cwd: string,
  ) {
    return yield* sourceControlProvider(cwd).pipe(
      Effect.map((provider) => sourceControlDefinitions.get(provider.kind).changeRequest),
      Effect.orElseSucceed(() => UNKNOWN_SOURCE_CONTROL_CLIENT.changeRequest),
    );
  });
  const serverSettingsService = yield* ServerSettings.ServerSettingsService;
  const pullRequests = yield* PullRequestService.PullRequestService;
  const threads = yield* WorkspaceThreadRecords;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const scopeServices = yield* RuntimePolicy.captureProjectScopeServices();
  const isProjectlessCwd = (cwd: string) => RuntimePolicy.isProjectlessCwd(cwd, scopeServices);
  const projectSettingsFor = Effect.fnUntraced(function* (input: {
    readonly cwd: string;
    readonly threadId?: ThreadId | undefined;
    readonly projectId?: ProjectId | undefined;
  }) {
    const settings = yield* serverSettingsService.getSettings;
    if (!hasProjectSettingsOverrides(settings))
      return { settings, projectId: null as ProjectId | null };
    const shellProjectId =
      input.threadId === undefined
        ? null
        : yield* threads.getThreadShell(input.threadId).pipe(
            Effect.map((thread) => thread?.projectId ?? null),
            Effect.orElseSucceed(() => null),
          );
    const rawProjectId =
      shellProjectId ??
      input.projectId ??
      (yield* projects.findActiveByWorkspaceRoot(input.cwd).pipe(
        Effect.map((project) => Option.getOrNull(project)?.projectId ?? null),
        Effect.orElseSucceed(() => null),
      ));
    const projectId =
      (yield* RuntimePolicy.resolveBusinessProjectId(
        { threadId: input.threadId, projectId: rawProjectId, cwd: input.cwd },
        scopeServices,
      )) ?? null;
    return { settings: resolveProjectSettings(settings, projectId).settings, projectId };
  });
  const readThreadContext = Effect.fnUntraced(
    function* (threadId: ThreadId | undefined) {
      if (threadId === undefined) return undefined;
      const { items } = yield* threads.getThreadTranscript(threadId);
      const selected = selectHistory({
        messages: items.flatMap(({ item }) => historicalMessage(limitCommandOutput(item)) ?? []),
        coverage: "Digest of the thread that made this change, oldest first.",
        budget: PR_THREAD_CONTEXT_BYTES,
      });
      return selected.messages.length === 0
        ? undefined
        : renderHistory(selected.messages, selected.context);
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catch((error) =>
          Effect.logWarning("GitManager.readThreadContext failed", {
            threadId,
            errorTag: error._tag,
          }).pipe(Effect.as(undefined)),
        ),
      ),
  );
  // Hands the base T3 recorded for a branch to the host, whose own tools may keep it elsewhere.
  // Best-effort: nothing T3 does reads it back from there.
  const shareBranchBase = Effect.fn("GitManager.shareBranchBase")(function* (
    cwd: string,
    branch: string,
  ) {
    const baseBranch = yield* gitCore
      .readBranchBase(cwd, branch)
      .pipe(Effect.orElseSucceed(() => null));
    if (baseBranch === null) return;
    const provider = yield* sourceControlProvider(cwd).pipe(Effect.orElseSucceed(() => null));
    yield* provider?.recordBranchBase?.({ cwd, branch, baseBranch }) ?? Effect.void;
  });
  // Publishing a branch that tracks its base records that base first, even when the push then
  // fails, so the host hears of it after every successful push rather than the first attempt.
  const pushCurrentBranch = Effect.fn("GitManager.pushCurrentBranch")(function* (
    cwd: string,
    branch: string | null,
  ) {
    const result = yield* gitCore.pushCurrentBranch(cwd, branch);
    if (result.status === "pushed" && result.branch) {
      yield* shareBranchBase(cwd, result.branch);
    }
    return result;
  });
  const createPrNeedsPush = Effect.fn("GitManager.createPrNeedsPush")(function* (
    cwd: string,
    status: {
      readonly branch: string | null;
      readonly hasUpstream: boolean;
      readonly aheadCount: number;
    },
  ) {
    if (!status.branch) return false;
    if (!status.hasUpstream || status.aheadCount > 0) return true;
    // A current upstream says nothing about a separate push remote, which may lack HEAD.
    const target = yield* gitCore
      .resolvePushTarget(cwd, { branch: status.branch, hasUpstream: true })
      .pipe(Effect.orElseSucceed(() => null));
    return target?.viaPushRemote === true;
  });
  const readWorktreeCreationSettings = serverSettingsService.getSettings.pipe(
    Effect.map((settings) => ({
      worktreesDirectory: settings.worktreesDirectory,
    })),
    Effect.orElseSucceed(() => ({ worktreesDirectory: "" })),
  );
  const createWorktree: GitManager["Service"]["createWorktree"] = Effect.fn(
    "GitManager.createWorktree",
  )(function* (input, options) {
    const submodules =
      options?.submodules !== undefined
        ? options.submodules
        : yield* projectSettingsFor(input).pipe(
            Effect.map(({ settings }) => settings.worktreeSubmodules),
            Effect.orElseSucceed(() => null),
          );
    const result = yield* gitCore.createWorktree(input, {
      ...(yield* readWorktreeCreationSettings),
      ...options,
      submodules,
    });
    if (input.newRefName && input.baseRefName) {
      yield* shareBranchBase(input.cwd, input.newRefName);
    }
    return result;
  });

  const readRepositoryInstructions = Effect.fn("GitManager.readRepositoryInstructions")(
    function* (cwd: string, fileName: string) {
      const root = yield* fileSystem.realPath(cwd);
      const instructionPath = yield* fileSystem.realPath(path.join(root, fileName));
      const relative = path.relative(root, instructionPath);
      if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
        return "";
      }
      const info = yield* fileSystem.stat(instructionPath);
      if (info.type !== "File" || info.size > ByteSize.bytes(20_000)) {
        return "";
      }
      return (yield* fileSystem.readFileString(instructionPath)).trim();
    },
    Effect.orElseSucceed(() => ""),
  );

  const readRecentCommitSubjects = (cwd: string) =>
    gitCore
      .execute({
        operation: "GitManager.readRecentCommitSubjects",
        cwd,
        args: ["log", "-n", "20", "--no-merges", "--no-show-signature", "--pretty=format:%s"],
      })
      .pipe(
        Effect.map((result) =>
          result.stdout
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line.length > 0),
        ),
        Effect.orElseSucceed(() => []),
      );

  const resolveStylePolicy = Effect.fn("GitManager.resolveStylePolicy")(function* (
    cwd: string,
    settings: SourceControlTextGenerationSettings,
  ) {
    switch (settings.style.mode) {
      case "conventional_commits":
        return conventionalCommitsTextGenerationPolicy;
      case "custom":
        return customTextGenerationPolicy(
          settings.style.customInstructions
            ? {
                commitInstructions: settings.style.customInstructions,
                changeRequestInstructions: settings.style.customInstructions,
              }
            : {},
        );
      case "repo_conventions": {
        const subjects = yield* readRecentCommitSubjects(cwd);
        const agentInstructions = yield* readRepositoryInstructions(cwd, "AGENTS.md");
        const examples = [
          ...(subjects.length > 0
            ? [["Recent commit subjects from this repository:", ...subjects].join("\n")]
            : []),
          ...(agentInstructions ? [`Local AGENTS.md:\n${agentInstructions}`] : []),
        ].join("\n\n");
        if (!examples) {
          return repositoryConventionsTextGenerationPolicy;
        }
        return {
          ...repositoryConventionsTextGenerationPolicy,
          commitInstructions: `${repositoryConventionsTextGenerationPolicy.commitInstructions}\n\n${examples}`,
          changeRequestInstructions: `${repositoryConventionsTextGenerationPolicy.changeRequestInstructions}\n\n${examples}`,
        };
      }
    }
  });
  const randomUUIDv4 = (cwd: string) =>
    random.uuidV4().pipe(
      Effect.mapError(
        (cause) =>
          new GitManagerError({
            operation: "randomUUIDv4",
            cwd,
            detail: "Failed to generate Git operation identifier.",
            cause,
          }),
      ),
    );
  const tempDir = yield* Config.String("TMPDIR").pipe(
    Config.orElse(() => Config.String("TEMP")),
    Config.orElse(() => Config.String("TMP")),
    Config.withDefault("/tmp"),
  );
  const canonicalizeExistingPath = (value: string) =>
    fileSystem.realPath(value).pipe(Effect.orElseSucceed(() => value));

  const gitReads = makePrLookupGitReads({ canonicalizeExistingPath });
  const remote = makeGitManagerRemote({
    gitCore,
    sourceControlProviders,
    sourceControlProvider,
    readRemoteUrl,
    gitReads,
  });
  const status = yield* makeGitManagerStatus({
    gitCore,
    isProjectlessCwd,
    gitReads,
    remote,
  });
  const statusLookup = yield* makeGitManagerStatusLookup({
    gitCore,
    isProjectlessCwd,
    readRemoteUrl,
    gitReads,
    status,
    remote,
  });
  const invalidateStatus: GitManager["Service"]["invalidateStatus"] = Effect.fn("invalidateStatus")(
    function* (cwd) {
      yield* status.invalidateStatus(cwd);
      yield* statusLookup.forgetPrLookupGitState(cwd);
    },
  );
  const prBranch = makeGitManagerPullRequestBranch({
    gitCore,
    sourceControlProvider,
    readRemoteUrl,
    isProjectlessCwd,
  });
  const prepareThread = makeGitManagerPreparePullRequestThread({
    gitCore,
    sourceControlProvider,
    projectSetupScriptRunner,
    canonicalizeExistingPath,
    readWorktreeCreationSettings,
    projectSettingsFor,
    prBranch,
    invalidateStatus,
  });
  const stackedPullRequest = makeGitManagerStackedPullRequest({
    gitCore,
    sourceControlProvider,
    remote,
    fileSystem,
    path,
    tempDir,
    randomUUIDv4,
    pushCurrentBranch,
    createPrNeedsPush,
    changeRequestTermsFor,
    invalidateStatus,
    projects,
    pullRequests,
    textGeneration,
    resolveStylePolicy,
    readThreadContext,
    limitContext,
  });
  const stacked = makeGitManagerStackedActions({
    gitCore,
    textGeneration,
    projectSettingsFor,
    randomUUIDv4,
    pushCurrentBranch,
    createPrNeedsPush,
    changeRequestTermsFor,
    invalidateStatus,
    stackedPullRequest,
    resolveStylePolicy,
  });

  return GitManager.of({
    createWorktree,
    localStatus: status.localStatus,
    remoteStatus: status.remoteStatus,
    status: status.status,
    branchPullRequest: statusLookup.branchPullRequest,
    checkedOutPullRequest: prBranch.checkedOutPullRequest,
    invalidateLocalStatus: status.invalidateLocalStatus,
    invalidateRemoteStatus: status.invalidateRemoteStatus,
    invalidateStatus,
    invalidateLocalStatusReads: status.invalidateLocalStatusReads,
    invalidateRemoteStatusReads: status.invalidateRemoteStatusReads,
    invalidateStatusReads: status.invalidateStatusReads,
    resolvePullRequest: prBranch.resolvePullRequest,
    preparePullRequestThread: prepareThread.preparePullRequestThread,
    runStackedAction: stacked.runStackedAction,
    createPullRequest: stackedPullRequest.createPullRequest,
    subscribePullRequestStateChanges: status.subscribePullRequestStateChanges,
  });
});

export const layer = Layer.effect(GitManager, make).pipe(
  Layer.provideMerge(VcsStatusAuthority.layer),
);

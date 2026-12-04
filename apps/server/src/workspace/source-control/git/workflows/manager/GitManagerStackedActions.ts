import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import {
  GitActionProgressEvent,
  GitActionProgressPhase,
  GitCommandError,
  GitManagerError,
  GitRunStackedActionResult,
  type GitRunStackedActionInput,
  GitStackedAction,
  type GitManagerServiceError,
} from "@exodus/contracts/workspace";
import { ModelSelection } from "@exodus/contracts/execution";
import type { ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  ServerSettings as ServerSettingsSnapshot,
  ServerSettingsError,
  SourceControlWritingStyleSettings,
} from "@exodus/contracts/host";
import { resolveAutoFeatureBranchName, sanitizeFeatureBranchName } from "@exodus/shared/git";
import type { ChangeRequestTerminology } from "@exodus/source-control-core/shared/definition";
import type { TextGenerationPolicy } from "@exodus/provider-core/server/textGenerationPolicy";
import { WorkspaceTextGeneration } from "../../../forge/workspaceTextGeneration.ts";
import * as GitVcsDriver from "../../driver/GitVcsDriver.ts";
import * as ServerSettings from "../../../../../host/settings/serverSettings.ts";
import * as SourceControlRateLimit from "@exodus/source-control-core/server/SourceControlRateLimit";
import type {
  GitActionProgressReporter,
  GitManager,
  GitRunStackedActionOptions,
} from "../GitManagerContract.ts";

export interface SourceControlTextGenerationSettings {
  readonly modelSelection: ModelSelection;
  readonly projectId: ProjectId | null;
  readonly style: SourceControlWritingStyleSettings;
}

const COMMIT_TIMEOUT_MS = 10 * 60_000;
const MAX_PROGRESS_TEXT_LENGTH = 500;
const SHORT_SHA_LENGTH = 7;
const TOAST_DESCRIPTION_MAX = 72;

type StripProgressContext<T> = T extends any ? Omit<T, "actionId" | "cwd" | "action"> : never;
type GitActionProgressPayload = StripProgressContext<GitActionProgressEvent>;
export type GitActionProgressEmitter = (
  event: GitActionProgressPayload,
) => Effect.Effect<void, never>;

export function limitContext(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars)}\n\n[truncated]`;
}

function shortenSha(sha: string | undefined): string | null {
  if (!sha) return null;
  return sha.slice(0, SHORT_SHA_LENGTH);
}

function truncateText(
  value: string | undefined,
  maxLength = TOAST_DESCRIPTION_MAX,
): string | undefined {
  if (!value) return undefined;
  if (value.length <= maxLength) return value;
  if (maxLength <= 3) return "...".slice(0, maxLength);
  return `${value.slice(0, Math.max(0, maxLength - 3)).trimEnd()}...`;
}

function withDescription(title: string, description: string | undefined) {
  return description ? { title, description } : { title };
}

export function summarizeGitActionResult(
  result: Pick<GitRunStackedActionResult, "commit" | "push" | "pr">,
  terms: ChangeRequestTerminology,
): {
  title: string;
  description?: string;
} {
  if (result.pr.status === "created" || result.pr.status === "opened_existing") {
    const prNumber = result.pr.number ? ` #${result.pr.number}` : "";
    const title = `${result.pr.status === "created" ? "Created" : "Opened"} ${terms.shortLabel}${prNumber}`;
    return withDescription(title, truncateText(result.pr.title));
  }

  if (result.push.status === "pushed") {
    const shortSha = shortenSha(result.commit.commitSha);
    const branch = result.push.upstreamBranch ?? result.push.branch;
    const pushedCommitPart = shortSha ? ` ${shortSha}` : "";
    const branchPart = branch ? ` to ${branch}` : "";
    return withDescription(
      `Pushed${pushedCommitPart}${branchPart}`,
      truncateText(result.commit.subject),
    );
  }

  if (result.commit.status === "created") {
    const shortSha = shortenSha(result.commit.commitSha);
    const title = shortSha ? `Committed ${shortSha}` : "Committed changes";
    return withDescription(title, truncateText(result.commit.subject));
  }

  return { title: "Done" };
}

// A backstop for models that ignore the preset's lowercase instruction; acronyms and names like GitHub are left alone.
const CONVENTIONAL_CAPITALIZED_DESCRIPTION =
  /^([a-z]+(?:\([^)\n]*\))?!?: )([A-Z][a-z]*)(?![A-Za-z0-9])/;

function sanitizeCommitMessage(
  generated: {
    subject: string;
    body: string;
    branch?: string | undefined;
  },
  conventionalCommits: boolean,
): {
  subject: string;
  body: string;
  branch?: string | undefined;
} {
  const rawSubject = generated.subject.trim().split(/\r?\n/g)[0]?.trim() ?? "";
  const trimmedSubject = rawSubject.replace(/[.]+$/g, "").trim();
  const subject = conventionalCommits
    ? trimmedSubject.replace(
        CONVENTIONAL_CAPITALIZED_DESCRIPTION,
        (_, prefix: string, word: string) => prefix + word.toLowerCase(),
      )
    : trimmedSubject;
  const safeSubject = subject.length > 0 ? subject.slice(0, 72).trimEnd() : "Update project files";
  return {
    subject: safeSubject,
    body: generated.body.trim(),
    ...(generated.branch !== undefined ? { branch: generated.branch } : {}),
  };
}

function sanitizeProgressText(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length <= MAX_PROGRESS_TEXT_LENGTH) {
    return trimmed;
  }
  return trimmed.slice(0, MAX_PROGRESS_TEXT_LENGTH).trimEnd();
}

interface CommitAndBranchSuggestion {
  subject: string;
  body: string;
  branch?: string | undefined;
  commitMessage: string;
}

function isCommitAction(
  action: GitStackedAction,
): action is "commit" | "commit_push" | "commit_push_pr" {
  return action === "commit" || action === "commit_push" || action === "commit_push_pr";
}

function formatCommitMessage(subject: string, body: string): string {
  const trimmedBody = body.trim();
  if (trimmedBody.length === 0) {
    return subject;
  }
  return `${subject}\n\n${trimmedBody}`;
}

function parseCustomCommitMessage(raw: string): { subject: string; body: string } | null {
  const normalized = raw.replace(/\r\n/g, "\n").trim();
  if (normalized.length === 0) {
    return null;
  }

  const [firstLine, ...rest] = normalized.split("\n");
  const subject = firstLine?.trim() ?? "";
  if (subject.length === 0) {
    return null;
  }

  return {
    subject,
    body: rest.join("\n").trim(),
  };
}

export interface GitManagerStackedActionsDeps {
  readonly gitCore: GitVcsDriver.GitVcsDriver["Service"];
  readonly textGeneration: WorkspaceTextGeneration["Service"];
  readonly projectSettingsFor: (input: {
    readonly cwd: string;
    readonly threadId?: ThreadId | undefined;
    readonly projectId?: ProjectId | undefined;
  }) => Effect.Effect<
    { settings: ServerSettingsSnapshot; projectId: ProjectId | null },
    ServerSettingsError,
    never
  >;
  readonly randomUUIDv4: (cwd: string) => Effect.Effect<string, GitManagerError, never>;
  readonly pushCurrentBranch: (
    cwd: string,
    branch: string | null,
  ) => Effect.Effect<GitVcsDriver.GitPushResult, GitCommandError, never>;
  readonly createPrNeedsPush: (
    cwd: string,
    status: {
      readonly branch: string | null;
      readonly hasUpstream: boolean;
      readonly aheadCount: number;
    },
  ) => Effect.Effect<boolean, GitManagerServiceError>;
  readonly changeRequestTermsFor: (cwd: string) => Effect.Effect<ChangeRequestTerminology, never>;
  readonly invalidateStatus: GitManager["Service"]["invalidateStatus"];
  readonly stackedPullRequest: {
    readonly runPrStep: (
      settings: SourceControlTextGenerationSettings,
      cwd: string,
      fallbackBranch: string | null,
      threadId: ThreadId | undefined,
      emit: GitActionProgressEmitter,
      pushRemoteRef?: { readonly remoteName: string; readonly upstreamRef: string },
    ) => Effect.Effect<GitRunStackedActionResult["pr"], GitManagerServiceError, never>;
    readonly ensurePrHeadIsNotBase: (
      cwd: string,
      status: { branch: string; upstreamRef: string | null; hasUpstream: boolean },
      changeRequestLabel: string,
    ) => Effect.Effect<void, GitCommandError | GitManagerServiceError, never>;
    readonly buildCompletionToast: (
      cwd: string,
      result: Pick<GitRunStackedActionResult, "action" | "branch" | "commit" | "push" | "pr">,
    ) => Effect.Effect<
      GitRunStackedActionResult["toast"],
      GitManagerServiceError | GitCommandError
    >;
  };
  readonly resolveStylePolicy: (
    cwd: string,
    settings: SourceControlTextGenerationSettings,
  ) => Effect.Effect<TextGenerationPolicy, GitCommandError, never>;
}

export const makeGitManagerStackedActions = (deps: GitManagerStackedActionsDeps) => {
  const {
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
  } = deps;
  const { runPrStep, ensurePrHeadIsNotBase, buildCompletionToast } = stackedPullRequest;
  const asUserAction = Effect.provideService(SourceControlRateLimit.Interactive, true);

  const createProgressEmitter = (
    input: { cwd: string; action: GitStackedAction },
    options?: GitRunStackedActionOptions,
  ) =>
    (options?.actionId === undefined
      ? randomUUIDv4(input.cwd)
      : Effect.succeed(options.actionId)
    ).pipe(
      Effect.map((actionId) => {
        const reporter = options?.progressReporter;
        const emit = (event: GitActionProgressPayload) =>
          reporter
            ? reporter.publish({
                actionId,
                cwd: input.cwd,
                action: input.action,
                ...event,
              } as GitActionProgressEvent)
            : Effect.void;

        return {
          actionId,
          emit,
        };
      }),
    );
  type CommitSelection = Pick<GitRunStackedActionInput, "filePaths" | "amend" | "useStagedOnly">;
  const resolveCommitAndBranchSuggestion = Effect.fn("resolveCommitAndBranchSuggestion")(function* (
    input: CommitSelection & {
      cwd: string;
      branch: string | null;
      commitMessage?: string;
      includeBranch?: boolean;
      settings: SourceControlTextGenerationSettings;
    },
  ) {
    const customCommit = parseCustomCommitMessage(input.commitMessage ?? "");
    const context = yield* gitCore.prepareCommitContext(input.cwd, input.filePaths, {
      includePatch: customCommit === null,
      ...(input.useStagedOnly ? { useStagedOnly: true } : {}),
      ...(input.amend ? { amend: true } : {}),
    });
    if (!context && !(input.amend && customCommit)) {
      return null;
    }

    if (customCommit) {
      return {
        subject: customCommit.subject,
        body: customCommit.body,
        ...(input.includeBranch ? { branch: sanitizeFeatureBranchName(customCommit.subject) } : {}),
        commitMessage: formatCommitMessage(customCommit.subject, customCommit.body),
      };
    }

    if (!context) return null;
    const policy = yield* resolveStylePolicy(input.cwd, input.settings);

    const generated = yield* textGeneration
      .generateCommitMessage({
        cwd: input.cwd,
        branch: input.branch,
        stagedSummary: limitContext(context.stagedSummary, 8_000),
        stagedPatch: limitContext(context.stagedPatch, 50_000),
        ...(input.includeBranch ? { includeBranch: true } : {}),
        ...(policy ? { policy } : {}),
        modelSelection: input.settings.modelSelection,
        projectId: input.settings.projectId,
      })
      .pipe(
        Effect.map((result) =>
          sanitizeCommitMessage(result, policy?.kind === "conventional_commits"),
        ),
      );

    return {
      subject: generated.subject,
      body: generated.body,
      ...(generated.branch !== undefined ? { branch: generated.branch } : {}),
      commitMessage: formatCommitMessage(generated.subject, generated.body),
    };
  });

  const runCommitStep = Effect.fn("runCommitStep")(function* (
    settings: SourceControlTextGenerationSettings,
    cwd: string,
    action: "commit" | "commit_push" | "commit_push_pr",
    branch: string | null,
    commitMessage?: string,
    preResolvedSuggestion?: CommitAndBranchSuggestion,
    selection: CommitSelection = {},
    progressReporter?: GitActionProgressReporter,
    actionId?: string,
  ) {
    const emit = (event: GitActionProgressPayload) =>
      progressReporter && actionId
        ? progressReporter.publish({
            actionId,
            cwd,
            action,
            ...event,
          } as GitActionProgressEvent)
        : Effect.void;

    const { filePaths, amend } = selection;
    const stagedOnly = selection.useStagedOnly === true && filePaths === undefined;
    const noChanges = () =>
      stagedOnly || amend
        ? Effect.fail(
            new GitManagerError({
              operation: "runCommitStep",
              cwd,
              detail: stagedOnly
                ? "There are no staged changes to commit."
                : "There are no changes to amend. Supply a commit message to amend the message only.",
            }),
          )
        : Effect.succeed({ status: "skipped_no_changes" as const });
    const customCommit = parseCustomCommitMessage(commitMessage ?? "");
    let suggestion: CommitAndBranchSuggestion | null | undefined =
      preResolvedSuggestion ??
      (customCommit && {
        ...customCommit,
        commitMessage: formatCommitMessage(customCommit.subject, customCommit.body),
      });
    if (!suggestion) {
      const needsGeneration = !commitMessage?.trim();
      if (needsGeneration) {
        yield* emit({
          kind: "phase_started",
          phase: "commit",
          label: "Generating commit message...",
        });
      }
      suggestion = yield* resolveCommitAndBranchSuggestion({
        cwd,
        branch,
        ...(commitMessage ? { commitMessage } : {}),
        ...selection,
        settings,
      });
    }
    if (!suggestion) {
      return yield* noChanges();
    }

    yield* emit({
      kind: "phase_started",
      phase: "commit",
      label: "Committing...",
    });

    let currentHookName: string | null = null;
    const commitProgress =
      progressReporter && actionId
        ? {
            onOutputLine: ({ stream, text }: { stream: "stdout" | "stderr"; text: string }) => {
              const sanitized = sanitizeProgressText(text);
              if (!sanitized) {
                return Effect.void;
              }
              return emit({
                kind: "hook_output",
                hookName: currentHookName,
                stream,
                text: sanitized,
              });
            },
            onHookStarted: (hookName: string) => {
              currentHookName = hookName;
              return emit({
                kind: "hook_started",
                hookName,
              });
            },
            onHookFinished: ({
              hookName,
              exitCode,
              durationMs,
            }: {
              hookName: string;
              exitCode: number | null;
              durationMs: number | null;
            }) => {
              if (currentHookName === hookName) {
                currentHookName = null;
              }
              return emit({
                kind: "hook_finished",
                hookName,
                exitCode,
                durationMs,
              });
            },
          }
        : null;
    const committed = yield* gitCore
      .commit(cwd, suggestion.subject, suggestion.body, {
        timeoutMs: COMMIT_TIMEOUT_MS,
        ...(amend ? { amend: true } : {}),
        ...(stagedOnly
          ? { requireStagedChanges: !amend || customCommit === null }
          : {
              stage: {
                ...(filePaths ? { filePaths } : {}),
                ...(!preResolvedSuggestion && customCommit ? { unverified: true } : {}),
              },
            }),
        ...(commitProgress ? { progress: commitProgress } : {}),
      })
      .pipe(Effect.catchTags({ GitNothingToCommitError: () => Effect.succeed(null) }));
    if (!committed) {
      return yield* noChanges();
    }
    const { commitSha } = committed;
    if (currentHookName !== null) {
      yield* emit({
        kind: "hook_finished",
        hookName: currentHookName,
        exitCode: 0,
        durationMs: null,
      });
      currentHookName = null;
    }
    return {
      status: "created" as const,
      commitSha,
      subject: suggestion.subject,
    };
  });
  const runFeatureBranchStep = Effect.fn("runFeatureBranchStep")(function* (
    settings: SourceControlTextGenerationSettings,
    cwd: string,
    branch: string | null,
    commitMessage?: string,
    selection: CommitSelection = {},
  ) {
    const suggestion = yield* resolveCommitAndBranchSuggestion({
      cwd,
      branch,
      ...(commitMessage ? { commitMessage } : {}),
      ...selection,
      includeBranch: true,
      settings,
    });
    if (!suggestion) {
      return yield* new GitManagerError({
        operation: "runFeatureBranchStep",
        cwd,
        detail: "Cannot create a feature branch because there are no changes to commit.",
      });
    }

    const preferredBranch = suggestion.branch ?? sanitizeFeatureBranchName(suggestion.subject);
    const existingBranchNames = yield* gitCore.listLocalBranchNames(cwd);
    const resolvedBranch = resolveAutoFeatureBranchName(existingBranchNames, preferredBranch);

    yield* gitCore.createRef({ cwd, refName: resolvedBranch });
    yield* Effect.scoped(gitCore.switchRef({ cwd, refName: resolvedBranch }));

    return {
      branchStep: { status: "created" as const, name: resolvedBranch },
      resolvedCommitMessage: suggestion.commitMessage,
      resolvedCommitSuggestion: suggestion,
    };
  });

  const runStackedAction: GitManager["Service"]["runStackedAction"] = Effect.fn("runStackedAction")(
    function* (input, options) {
      const progress = yield* createProgressEmitter(input, options);
      const currentPhase = yield* Ref.make<Option.Option<GitActionProgressPhase>>(Option.none());

      const runAction = Effect.fn("runStackedAction.runAction")(function* (): Effect.fn.Return<
        GitRunStackedActionResult,
        GitManagerServiceError
      > {
        const initialStatus = yield* gitCore.statusDetails(input.cwd);
        const wantsCommit = isCommitAction(input.action);
        const wantsPush =
          input.action === "push" ||
          input.action === "commit_push" ||
          input.action === "commit_push_pr" ||
          (input.action === "create_pr" &&
            (!initialStatus.hasUpstream || (yield* createPrNeedsPush(input.cwd, initialStatus))));
        const wantsPr = input.action === "create_pr" || input.action === "commit_push_pr";

        if (input.featureBranch && !wantsCommit) {
          return yield* new GitManagerError({
            operation: "runStackedAction",
            cwd: input.cwd,
            detail: "Feature-branch checkout is only supported for commit actions.",
          });
        }
        const phases: GitActionProgressPhase[] = [
          ...(input.featureBranch ? (["branch"] as const) : []),
          ...(wantsCommit ? (["commit"] as const) : []),
          ...(wantsPush ? (["push"] as const) : []),
          ...(wantsPr ? (["pr"] as const) : []),
        ];

        yield* progress.emit({
          kind: "action_started",
          phases,
        });

        if (!input.featureBranch && wantsPush && !initialStatus.branch) {
          return yield* new GitManagerError({
            operation: "runStackedAction",
            cwd: input.cwd,
            detail: "Cannot push from detached HEAD.",
          });
        }
        if (!input.featureBranch && wantsPr && !initialStatus.branch) {
          return yield* new GitManagerError({
            operation: "runStackedAction",
            cwd: input.cwd,
            detail: "Cannot create a pull request from detached HEAD.",
          });
        }

        const selection: CommitSelection = {
          ...(input.filePaths ? { filePaths: input.filePaths } : {}),
          ...(input.amend ? { amend: true } : {}),
          ...(input.useStagedOnly ? { useStagedOnly: true } : {}),
        };
        let branchStep: { status: "created" | "skipped_not_requested"; name?: string };
        let commitMessageForStep = input.commitMessage;
        let preResolvedCommitSuggestion: CommitAndBranchSuggestion | undefined = undefined;

        const textGenerationSettings = yield* projectSettingsFor(input).pipe(
          Effect.flatMap(({ settings, projectId }) =>
            settings.sourceControlWriterModelSelection === null
              ? Effect.succeed({
                  modelSelection: settings.textGenerationModelSelection,
                  projectId,
                  style: settings.sourceControlWritingStyle,
                })
              : textGeneration.getProviders.pipe(
                  Effect.map((providers) => ({
                    modelSelection: ServerSettings.resolveSourceControlWriterModelSelection(
                      settings,
                      providers,
                      projectId,
                    ),
                    projectId,
                    style: settings.sourceControlWritingStyle,
                  })),
                ),
          ),
          Effect.mapError(
            (cause) =>
              new GitManagerError({
                operation: "runStackedAction",
                cwd: input.cwd,
                detail: "Failed to get server settings.",
                cause,
              }),
          ),
        );

        if (input.featureBranch) {
          yield* Ref.set(currentPhase, Option.some("branch"));
          yield* progress.emit({
            kind: "phase_started",
            phase: "branch",
            label: "Preparing feature branch...",
          });
          const result = yield* runFeatureBranchStep(
            textGenerationSettings,
            input.cwd,
            initialStatus.branch,
            input.commitMessage,
            selection,
          );
          branchStep = result.branchStep;
          commitMessageForStep = result.resolvedCommitMessage;
          preResolvedCommitSuggestion = result.resolvedCommitSuggestion;
        } else {
          branchStep = { status: "skipped_not_requested" as const };
        }

        const currentBranch = branchStep.name ?? initialStatus.branch;
        const commitAction = isCommitAction(input.action) ? input.action : null;
        const changeRequestTerms = wantsPr ? yield* changeRequestTermsFor(input.cwd) : null;
        // A stale or missing origin/HEAD hides the default branch from status, so check here
        // before anything is committed or pushed to it.
        if (changeRequestTerms && !input.featureBranch && initialStatus.branch) {
          yield* ensurePrHeadIsNotBase(
            input.cwd,
            { ...initialStatus, branch: initialStatus.branch },
            changeRequestTerms.shortLabelWithArticle,
          );
        }

        const commit = commitAction
          ? yield* Ref.set(currentPhase, Option.some("commit")).pipe(
              Effect.flatMap(() =>
                runCommitStep(
                  textGenerationSettings,
                  input.cwd,
                  commitAction,
                  currentBranch,
                  commitMessageForStep,
                  preResolvedCommitSuggestion,
                  selection,
                  options?.progressReporter,
                  progress.actionId,
                ),
              ),
            )
          : { status: "skipped_not_requested" as const };

        const push = wantsPush
          ? yield* progress
              .emit({
                kind: "phase_started",
                phase: "push",
                label: "Pushing...",
              })
              .pipe(
                Effect.tap(() => Ref.set(currentPhase, Option.some("push"))),
                Effect.flatMap(() => pushCurrentBranch(input.cwd, currentBranch)),
              )
          : { status: "skipped_not_requested" as const };

        const pr = wantsPr
          ? yield* progress
              .emit({
                kind: "phase_started",
                phase: "pr",
                label: `Preparing ${changeRequestTerms?.shortLabel ?? "PR"}...`,
              })
              .pipe(
                Effect.tap(() => Ref.set(currentPhase, Option.some("pr"))),
                Effect.flatMap(() =>
                  runPrStep(
                    textGenerationSettings,
                    input.cwd,
                    currentBranch,
                    input.threadId,
                    progress.emit,
                    "pushRemote" in push && push.pushRemote && push.upstreamBranch
                      ? { remoteName: push.pushRemote, upstreamRef: push.upstreamBranch }
                      : undefined,
                  ),
                ),
              )
          : { status: "skipped_not_requested" as const };

        const toast = yield* buildCompletionToast(input.cwd, {
          action: input.action,
          branch: branchStep,
          commit,
          push,
          pr,
        });

        const result = {
          action: input.action,
          branch: branchStep,
          commit,
          push,
          pr,
          toast,
        };
        yield* progress.emit({
          kind: "action_finished",
          result,
        });
        return result;
      });

      return yield* runAction().pipe(
        Effect.ensuring(invalidateStatus(input.cwd)),
        Effect.tapError((error) =>
          Effect.flatMap(Ref.get(currentPhase), (phase) =>
            progress.emit({
              kind: "action_failed",
              phase: Option.getOrNull(phase),
              message: error.message,
            }),
          ),
        ),
      );
    },
    asUserAction,
  );

  return { runStackedAction };
};

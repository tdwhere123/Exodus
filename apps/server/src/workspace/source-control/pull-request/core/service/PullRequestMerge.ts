import { resolveProjectSettings } from "@exodus/shared/projectSettings";
import {
  PullRequestOperationError,
  type PullRequestAction,
  type PullRequestActionInput,
  type PullRequestRef,
  type PullRequestSummary,
  type PullRequestViewerPermissions,
} from "@exodus/contracts/workspace";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as ServerSettings from "../../../../../host/settings/serverSettings.ts";
import type {
  ProviderChangeRequestDetail,
  ProviderChangeRequestSummary,
  PullRequestProviderError,
} from "@exodus/source-control-core/server/PullRequestProvider";
import type { PullRequestReadCache } from "../PullRequestReadCache.ts";
import { isHeadSha, observeRead } from "./PullRequestServiceShared.ts";
import {
  type PullRequestError,
  type PullRequestMergeEvent,
  type SupportedProject,
} from "../pullRequestTypes.ts";

const ACTION_ACCESS_REFUSALS: Record<PullRequestAction, string> = {
  merge: "You need write access on this repository to merge.",
  ready:
    "You need write access on this repository, or to have opened this change request, to mark it ready for review.",
  draft:
    "You need write access on this repository, or to have opened this change request, to return it to a draft.",
  close:
    "You need write access on this repository, or to have opened this change request, to close it.",
  "update-branch":
    "You need write access on this repository, or to have opened this change request, to update its branch.",
  reopen:
    "You need write access on this repository, or to have opened this change request, to reopen it.",
  "enable-auto-merge":
    "Auto-merge needs write access on this repository, and the repository has to allow it.",
  "disable-auto-merge":
    "You need write access on this repository to stop it being merged for you once it is ready.",
  revert: "You need write access on this repository to open a revert pull request.",
  "delete-branch": "You need write access on the source repository to delete its branch.",
  "approve-workflows":
    "You need write access on this repository to approve workflows from a fork pull request.",
};

type ActionOutcome = {
  readonly repository: string;
  readonly summary: PullRequestSummary | undefined;
};

const runActionError = (detail: string) =>
  new PullRequestOperationError({ operation: "runAction", detail });

const refuseUnsupportedAction = (
  project: SupportedProject,
  input: PullRequestActionInput,
): Effect.Effect<void, PullRequestError> => {
  if (input.action === "delete-branch" && project.api.capabilities.deleteBranch !== true) {
    return Effect.fail(runActionError("This host cannot delete a change request's source branch."));
  }
  if (
    input.stackNumber !== undefined &&
    (project.api.capabilities.stackActions !== true ||
      !["merge", "update-branch"].includes(input.action) ||
      input.expectedStackHeads === undefined ||
      (input.action === "update-branch" && input.updateMethod !== "rebase"))
  ) {
    return Effect.fail(
      runActionError("This stack action is not supported or has no expected head revision."),
    );
  }
  if (!project.api.capabilities.actions.includes(input.action)) {
    return Effect.fail(runActionError(`This host cannot ${input.action} a change request.`));
  }
  if (
    input.mergeMethod !== undefined &&
    !project.api.capabilities.mergeMethods.includes(input.mergeMethod)
  ) {
    return Effect.fail(
      runActionError(`This host cannot merge with the ${input.mergeMethod} strategy.`),
    );
  }
  if (
    input.updateMethod !== undefined &&
    !(project.api.capabilities.updateMethods ?? []).includes(input.updateMethod)
  ) {
    return Effect.fail(
      runActionError(`This host cannot update a branch by ${input.updateMethod}.`),
    );
  }
  return Effect.void;
};

const pinExpectedHead = (
  project: SupportedProject,
  input: PullRequestActionInput,
  toPullRequestError: (operation: string) => (error: PullRequestProviderError) => PullRequestError,
): Effect.Effect<string | undefined, PullRequestError> => {
  const expected = input.expectedHeadSha;
  if (expected === undefined) return Effect.undefined;
  return project.api
    .getChangeRequest({
      cwd: project.project.workspaceRoot,
      repository: project.repository,
      host: project.host,
      number: input.number,
    })
    .pipe(
      Effect.mapError(toPullRequestError("runAction")),
      Effect.flatMap((current) =>
        typeof current.headSha === "string" && isHeadSha(current.headSha, expected)
          ? Effect.succeed(current.headSha)
          : Effect.fail(
              runActionError(
                `The head is now ${current.headSha ?? "unknown"}, not ${expected}. Review the new commits first.`,
              ),
            ),
      ),
    );
};

export type MergeDeps = {
  readonly requireProject: (
    ref: PullRequestRef,
  ) => Effect.Effect<SupportedProject, PullRequestError>;
  readonly viewerPermissionsOf: (
    project: SupportedProject,
    ref: PullRequestRef,
    operation: string,
    includeUpdateBranch?: boolean,
  ) => Effect.Effect<PullRequestViewerPermissions, PullRequestError>;
  readonly toPullRequestError: (
    operation: string,
  ) => (error: PullRequestProviderError) => PullRequestError;
  readonly toSummary: (
    project: SupportedProject,
    changeRequest: ProviderChangeRequestSummary | ProviderChangeRequestDetail,
    observedAt: number,
    reply?: boolean,
  ) => PullRequestSummary;
  readonly serverSettings: ServerSettings.ServerSettingsService["Service"];
  readonly refreshAfterTurn: (
    projectId: import("@exodus/contracts/protocol/identity").ProjectId,
    options?: { readonly pushed?: boolean },
  ) => Effect.Effect<void>;
  readonly canonicalRef: <I extends PullRequestRef>(input: I) => Effect.Effect<I, PullRequestError>;
  readonly readCache: PullRequestReadCache["Service"];
  readonly refScope: (ref: PullRequestRef) => string;
  readonly bumpRefEpoch: (ref: PullRequestRef) => void;
  readonly bumpListingsEpoch: () => number;
  readonly pullRequestRefreshes: SubscriptionRef.SubscriptionRef<number>;
  readonly mergedPullRequests: PubSub.PubSub<PullRequestMergeEvent>;
  readonly summaryUncached: (
    input: PullRequestRef,
  ) => Effect.Effect<PullRequestSummary, PullRequestError>;
};

const executeProviderAction = (
  deps: MergeDeps,
  project: SupportedProject,
  input: PullRequestActionInput,
  expectedHeadSha: string | undefined,
  removeAgentCreditsOnMerge: boolean,
): Effect.Effect<ActionOutcome, PullRequestError> =>
  project.api
    .runAction({
      cwd: project.project.workspaceRoot,
      repository: project.repository,
      host: project.host,
      number: input.number,
      action: input.action,
      ...(removeAgentCreditsOnMerge ? { removeAgentCreditsOnMerge: true } : {}),
      ...(input.stackNumber === undefined ? {} : { stackNumber: input.stackNumber }),
      ...(input.expectedStackHeads === undefined
        ? {}
        : { expectedStackHeads: input.expectedStackHeads }),
      ...(expectedHeadSha === undefined ? {} : { expectedHeadSha }),
      ...(input.mergeMethod === undefined ? {} : { mergeMethod: input.mergeMethod }),
      ...(input.updateMethod === undefined ? {} : { updateMethod: input.updateMethod }),
    })
    .pipe(
      Effect.ensuring(
        input.stackNumber === undefined ? Effect.void : deps.refreshAfterTurn(project.project.id),
      ),
      Effect.mapError(deps.toPullRequestError("runAction")),
      observeRead,
      Effect.map(({ value, observedAt }) => ({
        repository: project.repositoryKey !== null ? input.repository.trim() : project.repository,
        summary:
          value === undefined || input.stackNumber !== undefined
            ? undefined
            : deps.toSummary(project, value, observedAt, true),
      })),
    );

const authorizedAction = (
  deps: MergeDeps,
  project: SupportedProject,
  input: PullRequestActionInput,
): Effect.Effect<ActionOutcome, PullRequestError> =>
  deps.viewerPermissionsOf(project, input, "runAction", input.action === "update-branch").pipe(
    Effect.flatMap((viewer) => {
      const stackRebase = input.stackNumber !== undefined && input.action === "update-branch";
      if (stackRebase ? viewer.stackRebase !== true : !viewer.actions.includes(input.action)) {
        return Effect.fail(runActionError(ACTION_ACCESS_REFUSALS[input.action]));
      }
      if (
        !stackRebase &&
        input.updateMethod !== undefined &&
        !(viewer.updateMethods ?? []).includes(input.updateMethod)
      ) {
        return Effect.fail(runActionError(ACTION_ACCESS_REFUSALS["update-branch"]));
      }
      const mergeSettings =
        project.api.mergeMessageRewrite !== undefined &&
        input.stackNumber === undefined &&
        (input.action === "merge" || input.action === "enable-auto-merge")
          ? deps.serverSettings.getSettings.pipe(
              Effect.map(
                (settings) =>
                  resolveProjectSettings(settings, project.project.id).settings
                    .removeAgentCreditsOnMerge,
              ),
              Effect.mapError(() => runActionError("Could not read merge settings.")),
            )
          : Effect.succeed(false);
      return pinExpectedHead(project, input, deps.toPullRequestError).pipe(
        Effect.flatMap((expectedHeadSha) =>
          Effect.map(mergeSettings, (removeAgentCreditsOnMerge) => ({
            expectedHeadSha,
            removeAgentCreditsOnMerge,
          })),
        ),
        Effect.flatMap(({ expectedHeadSha, removeAgentCreditsOnMerge }) =>
          executeProviderAction(deps, project, input, expectedHeadSha, removeAgentCreditsOnMerge),
        ),
      );
    }),
  );

const runActionOnProject = (
  deps: MergeDeps,
  project: SupportedProject,
  input: PullRequestActionInput,
): Effect.Effect<ActionOutcome, PullRequestError> => {
  const operation = authorizedAction(deps, project, input);
  return input.action === "delete-branch" && project.api.withVerifiedCredential !== undefined
    ? project.api
        .withVerifiedCredential(
          {
            cwd: project.project.workspaceRoot,
            host: project.host,
            repository: project.repository,
          },
          () => operation.pipe(Effect.result),
        )
        .pipe(
          Effect.mapError(deps.toPullRequestError("runAction")),
          Effect.flatMap(Effect.fromResult),
        )
    : operation;
};

export const pullRequestMergeInput = Context.Reference<MergeDeps>(
  "@exodus/server/workspace/source-control/pull-request/core/service/PullRequestMerge/input",
  {
    defaultValue: () => {
      throw new Error("PullRequestMerge input missing");
    },
  },
);

export const makePullRequestMerge = Effect.gen(function* () {
  const deps = yield* pullRequestMergeInput;
  const runAction = (input: PullRequestActionInput) =>
    deps
      .requireProject(input)
      .pipe(
        Effect.flatMap((project) =>
          refuseUnsupportedAction(project, input).pipe(
            Effect.andThen(runActionOnProject(deps, project, input)),
          ),
        ),
      );

  const runActionAndInvalidate = Effect.fn("PullRequestService.runActionAndInvalidate")(function* (
    input: PullRequestActionInput,
  ) {
    const ref = yield* deps.canonicalRef(input);
    yield* deps.readCache.invalidate(deps.refScope(ref));
    const { repository, summary } = yield* runAction(input).pipe(
      Effect.ensuring(deps.readCache.invalidate(deps.refScope(ref))),
    );
    deps.bumpRefEpoch({ ...ref, repository });
    const listingsEpoch = deps.bumpListingsEpoch();
    yield* SubscriptionRef.set(deps.pullRequestRefreshes, listingsEpoch);
    if (input.action === "merge") {
      yield* confirmMerge(deps, input, repository, summary);
    }
    return input.replyWithSummary === true ? summary : undefined;
  });

  return {
    runAction: runActionAndInvalidate,
  };
});

const confirmMerge = Effect.fn("PullRequestService.confirmMerge")(function* (
  deps: MergeDeps,
  input: PullRequestActionInput,
  repository: string,
  summary: PullRequestSummary | undefined,
) {
  const merged = summary?.state === "merged" ? summary : null;
  const confirmed =
    merged?.mergedAt != null
      ? merged
      : yield* deps.summaryUncached({ ...input, repository }).pipe(
          Effect.map((reread) => (reread.state === "merged" ? reread : merged)),
          Effect.catch((error) =>
            Effect.logWarning("failed to confirm pull request merge", { error }).pipe(
              Effect.as(merged),
            ),
          ),
        );
  if (confirmed?.state === "merged") {
    yield* PubSub.publish(deps.mergedPullRequests, {
      projectId: input.projectId,
      repository,
      number: input.number,
      mergedAt: confirmed.mergedAt ?? DateTime.formatIso(yield* DateTime.now),
    });
  }
});

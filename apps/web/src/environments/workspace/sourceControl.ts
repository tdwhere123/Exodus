import { useAtomValue } from "@effect/atom-react";
import type {
  AtomCommandFailure,
  AtomCommandResult,
  AtomCommandSuccess,
} from "@exodus/client-runtime/transport/rpc";
import {
  createIssueEnvironmentAtoms,
  createIssueTrackerEnvironmentAtoms,
  createPullRequestEnvironmentAtoms,
  createReviewEnvironmentAtoms,
  createSourceControlEnvironmentAtoms,
  createVcsActionManager,
  createVcsEnvironmentAtoms,
  VcsActionUnavailableError,
  type RunVcsStackedActionInput,
} from "@exodus/client-runtime/workspace/source-control";
import {
  AuthSourceControlWriteScope,
  EnvironmentAuthorizationError,
} from "@exodus/contracts/access";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { m } from "~/i18n/messages";
import { useAtomCommand } from "~/rpc/atomHooks";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import { readEnvironmentScope, useEnvironmentScope } from "../access";

export const sourceControlEnvironment = createSourceControlEnvironmentAtoms(connectionAtomRuntime);
export const pullRequestEnvironment = createPullRequestEnvironmentAtoms(
  connectionAtomRuntime,
  {},
  {
    showPendingEdits: false,
  },
);
export const issueEnvironment = createIssueEnvironmentAtoms(connectionAtomRuntime);
export const issueTrackerEnvironment = createIssueTrackerEnvironmentAtoms(connectionAtomRuntime);
export const vcsEnvironment = createVcsEnvironmentAtoms(connectionAtomRuntime);
const vcsActionManager = createVcsActionManager(connectionAtomRuntime);
export const reviewEnvironment = createReviewEnvironmentAtoms(connectionAtomRuntime);

interface SourceControlActionScope {
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
}

const STACKED_ACTION_OPERATION = "run_change_request" as const;

export function useGitStackedAction(scope: SourceControlActionScope) {
  const isAllowed = useEnvironmentScope(scope.environmentId, AuthSourceControlWriteScope);
  const state = useAtomValue(vcsActionManager.stateAtom(scope));
  const ownsState = state.operation === STACKED_ACTION_OPERATION;

  const runStackedAction = useAtomCommand(vcsActionManager.runStackedAction(scope), {
    reportFailure: false,
  });
  const status = useEnvironmentQuery(
    scope.environmentId !== null && scope.cwd !== null
      ? vcsEnvironment.status({
          environmentId: scope.environmentId,
          input: { cwd: scope.cwd },
        })
      : null,
  );

  const resetError = () => {
    vcsActionManager.resetError(appAtomRegistry, scope, STACKED_ACTION_OPERATION);
  };

  type ActionResult = Awaited<ReturnType<typeof runStackedAction>>;

  const run = async (
    input: RunVcsStackedActionInput,
  ): Promise<
    AtomCommandResult<
      AtomCommandSuccess<ActionResult>,
      AtomCommandFailure<ActionResult> | VcsActionUnavailableError | EnvironmentAuthorizationError
    >
  > => {
    if (
      scope.environmentId === null ||
      !readEnvironmentScope(scope.environmentId, AuthSourceControlWriteScope)
    ) {
      return AsyncResult.failure<never, EnvironmentAuthorizationError>(
        Cause.fail(
          new EnvironmentAuthorizationError({
            requiredScope: AuthSourceControlWriteScope,
            message: m(msg("This connection cannot change source control.")),
          }),
        ),
      );
    }
    if (scope.cwd === null) {
      return AsyncResult.failure<never, VcsActionUnavailableError>(
        Cause.fail(
          new VcsActionUnavailableError({
            operation: STACKED_ACTION_OPERATION,
            environmentId: scope.environmentId,
            cwd: scope.cwd,
          }),
        ),
      );
    }
    const result = await runStackedAction(input);
    if (AsyncResult.isSuccess(result)) {
      status.refresh();
    }
    return result;
  };

  return {
    isAllowed,
    error: ownsState ? state.error : null,
    isPending: ownsState && state.isRunning,
    resetError,
    run,
  };
}

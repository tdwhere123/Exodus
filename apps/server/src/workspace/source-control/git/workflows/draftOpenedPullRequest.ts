import { GitManagerError } from "@exodus/contracts/workspace";
import type { ProjectId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { ProjectStoreV2 } from "../../../project/store/ProjectStore.ts";
import { createdPullRequestKey } from "../../pull-request/core/createdPullRequestKey.ts";
import type { PullRequestService } from "../../pull-request/core/PullRequestService.ts";

export interface GitCreatePullRequestResult {
  readonly status: "created" | "opened_existing";
  readonly url?: string;
  readonly number?: number;
  readonly baseBranch: string;
  readonly headBranch: string;
  readonly title: string;
  readonly completedSteps?: ReadonlyArray<string>;
}

export const draftOpenedPullRequest = Effect.fn("GitManager.draftOpened")(function* <
  E extends { readonly message: string },
>(
  input: { readonly cwd: string; readonly projectId: ProjectId },
  opened: GitCreatePullRequestResult,
  createsDrafts: Effect.Effect<boolean, E>,
  projects: Pick<ProjectStoreV2["Service"], "getShell">,
  pullRequests: Pick<PullRequestService["Service"], "summary" | "runAction">,
) {
  const partial = (detail: string, cause?: unknown) =>
    new GitManagerError({
      operation: "createPullRequest",
      cwd: input.cwd,
      detail,
      cause,
      completedSteps: opened.completedSteps ?? [opened.status],
      pullRequest: {
        ...(opened.number === undefined ? {} : { number: opened.number }),
        ...(opened.url === undefined ? {} : { url: opened.url }),
      },
    });
  const convert = Effect.gen(function* () {
    if (opened.status === "created" && (yield* createsDrafts)) return true;
    const project = yield* projects.getShell(input.projectId).pipe(
      Effect.map(Option.getOrUndefined),
      Effect.orElseSucceed(() => undefined),
    );
    const key = createdPullRequestKey({ pr: opened }, project?.repositoryIdentity);
    if (key === null) return false;
    const ref = { projectId: input.projectId, ...key };
    if (
      opened.status !== "opened_existing" ||
      !(yield* pullRequests.summary({ ...ref, allowStale: false })).isDraft
    ) {
      yield* pullRequests.runAction({ ...ref, action: "draft" });
    }
    return true;
  });
  const drafted = yield* convert.pipe(
    Effect.mapError((error) =>
      partial(`Opened the pull request, but could not make it a draft: ${error.message}`, error),
    ),
  );
  if (!drafted) {
    return yield* partial(
      "Opened the pull request, but the host does not list it yet to make it a draft.",
    );
  }
});

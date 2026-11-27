import type {
  GitRunStackedActionInput,
  GitRunStackedActionResult,
} from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";

import * as OrchestratorV2 from "../../../../execution/engine/commands/router/Orchestrator.ts";
import * as ProjectStore from "../../../project/store/ProjectStore.ts";
import * as RuntimePolicy from "../../../../execution/engine/projects/RuntimePolicy.ts";
import * as PullRequestService from "../../pull-request/core/PullRequestService.ts";

export const refreshPushedPullRequests = Effect.fn("refreshPushedPullRequests")(
  function* (
    input: Pick<GitRunStackedActionInput, "cwd" | "threadId" | "projectId">,
    result: Pick<GitRunStackedActionResult, "push">,
  ) {
    if (result.push.status !== "pushed") return;
    if (yield* RuntimePolicy.isProjectlessCwd(input.cwd)) return;
    const pullRequests = yield* PullRequestService.PullRequestService;
    if (input.threadId !== undefined) {
      const engine = yield* OrchestratorV2.OrchestratorV2;
      const thread = yield* engine.getThreadShell(input.threadId);
      if (thread !== null) {
        const businessProjectId = yield* RuntimePolicy.resolveBusinessProjectId({
          threadId: input.threadId,
          projectId: thread.projectId,
          cwd: input.cwd,
        });
        if (businessProjectId != null) {
          yield* pullRequests.refreshAfterTurn(businessProjectId, { pushed: true });
        }
        return;
      }
    }
    if (input.projectId !== undefined) {
      const businessProjectId = yield* RuntimePolicy.resolveBusinessProjectId({
        projectId: input.projectId,
        cwd: input.cwd,
      });
      if (businessProjectId != null) {
        yield* pullRequests.refreshAfterTurn(businessProjectId, { pushed: true });
      }
      return;
    }
    const projects = yield* (yield* ProjectStore.ProjectStoreV2).listShells();
    yield* Effect.forEach(
      yield* RuntimePolicy.filterProjectScoped(
        projects.filter((project) => project.workspaceRoot === input.cwd),
        (project) => ({ projectId: project.id, cwd: project.workspaceRoot }),
      ),
      (project) => pullRequests.refreshAfterTurn(project.id, { pushed: true }),
      { discard: true },
    );
  },
  Effect.ignore({ log: true }),
);

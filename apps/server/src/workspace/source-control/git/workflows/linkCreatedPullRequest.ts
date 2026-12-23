import type { CommandId, ThreadId } from "@exodus/contracts/protocol/identity";
import type { GitRunStackedActionResult } from "@exodus/contracts/workspace";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { WorkspaceThreadCommands } from "../../../project/store/workspaceThreadPorts.ts";
import * as RuntimePolicy from "../../../project/store/WorkspaceRuntimePolicy.ts";
import * as ProjectService from "../../../project/store/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../../project/store/RepositoryIdentityResolver.ts";
import { createdPullRequestKey } from "../../pull-request/core/createdPullRequestKey.ts";

/**
 * Never fails: the git action already succeeded and its result is on its way to the client, so
 * a link that cannot be made is logged and dropped.
 */
export const linkCreatedPullRequest: <E>(input: {
  readonly threadId: ThreadId;
  /** Where the action ran. */
  readonly cwd: string;
  readonly result: Pick<GitRunStackedActionResult, "pr">;
  readonly commandId: Effect.Effect<CommandId, E>;
}) => Effect.Effect<
  void,
  never,
  | WorkspaceThreadCommands
  | ProjectService.ProjectService
  | RepositoryIdentityResolver.RepositoryIdentityResolver
> = Effect.fn("linkCreatedPullRequest")(
  function* <E>(input: {
    readonly threadId: ThreadId;
    readonly cwd: string;
    readonly result: Pick<GitRunStackedActionResult, "pr">;
    readonly commandId: Effect.Effect<CommandId, E>;
  }) {
    const identities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
    const engine = yield* WorkspaceThreadCommands;
    const projects = yield* ProjectService.ProjectService;
    const thread = yield* engine
      .getThreadShell(input.threadId)
      .pipe(Effect.map(Option.fromNullishOr));
    if (Option.isNone(thread)) return;
    if (
      yield* RuntimePolicy.isProjectlessSession({
        threadId: input.threadId,
        projectId: thread.value.projectId,
        cwd: input.cwd,
      })
    ) {
      return;
    }
    if (thread.value.projectId === null) return;
    const project = Option.getOrUndefined(yield* projects.getShell(thread.value.projectId));
    const key = createdPullRequestKey(
      input.result,
      (yield* identities.resolve(input.cwd)) ?? project?.repositoryIdentity,
    );
    if (key === null) return;
    const commandId = yield* input.commandId;
    yield* engine
      .linkCreatedPullRequest({
        type: "thread.pull-request.link",
        commandId,
        threadId: input.threadId,
        ...key,
        source: "created",
      })
      .pipe(Effect.asVoid);
  },
  (effect, input) =>
    effect.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause as Cause.Cause<never>)
          : Effect.logWarning("failed to link created pull request to thread", {
              threadId: input.threadId,
            }),
      ),
    ),
);

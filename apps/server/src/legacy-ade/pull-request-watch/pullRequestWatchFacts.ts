import type { CommandId, ProjectId } from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2DomainEvent } from "@exodus/contracts/execution";
import type { ThreadPullRequestKey } from "@exodus/contracts/workspace";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

export class PullRequestWatchFactCommitError extends Schema.TaggedError<PullRequestWatchFactCommitError>()(
  "PullRequestWatchFactCommitError",
  { message: Schema.String },
) {}

export interface PullRequestWatchFactBatch {
  readonly commandId: CommandId;
  readonly projectId: ProjectId;
  readonly items: ReadonlyArray<{
    readonly key: ThreadPullRequestKey;
    readonly payload: Schema.Json;
    readonly commentOnly: boolean;
  }>;
}

export const PullRequestWatchFactBatch = Context.Reference<PullRequestWatchFactBatch | undefined>(
  "@exodus/server/legacy-ade/pull-request-watch/pullRequestWatchFacts/PullRequestWatchFactBatch",
  { defaultValue: () => undefined },
);

export const PullRequestWatchFactCommitParticipant = Context.Reference<
  (
    events: ReadonlyArray<OrchestrationV2DomainEvent>,
    batch: PullRequestWatchFactBatch,
  ) => Effect.Effect<
    void,
    PullRequestWatchFactCommitError | SqlError | Schema.SchemaError,
    SqlClient.SqlClient
  >
>("@exodus/server/legacy-ade/pull-request-watch/pullRequestWatchFacts/PullRequestWatchFactCommitParticipant", {
  defaultValue: () => () =>
    Effect.fail(
      new PullRequestWatchFactCommitError({
        message: "The PR watch fact writer is unavailable.",
      }),
    ),
});

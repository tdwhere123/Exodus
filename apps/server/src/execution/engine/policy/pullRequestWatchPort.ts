import type { OrchestrationV2DomainEvent, OrchestrationV2Notification } from "@exodus/contracts/execution";
import type { CommandId, ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import type { ThreadPullRequestKey } from "@exodus/contracts/workspace";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import type { SourceAuthorization } from "../../../access/disclosure/SourceAuthorization.ts";
import type { PullRequestWakeSuppression } from "../../../workspace/source-control/pull-request/observation/pullRequestWatchEvaluation.ts";

export interface PullRequestWatchWake {
  readonly text: string;
  readonly notification: OrchestrationV2Notification;
}

export interface WatchFactBatch {
  readonly commandId: CommandId;
  readonly projectId: ProjectId;
  readonly items: ReadonlyArray<{
    readonly key: ThreadPullRequestKey;
    readonly payload: Schema.Json;
    readonly commentOnly: boolean;
  }>;
}

export class PullRequestWatchFactWriteError extends Schema.TaggedError<PullRequestWatchFactWriteError>()(
  "PullRequestWatchFactWriteError",
  { message: Schema.String },
) {}

export interface PullRequestWatchPortShape {
  readonly classifyTarget: (sql: SqlClient.SqlClient, threadId: ThreadId) =>
    Effect.Effect<"native" | "exodus" | "unavailable", SqlError>;
  readonly authorizeWake: (input: {
    readonly threadId: ThreadId;
    readonly projectId: ProjectId;
    readonly pullRequestKey: string;
    readonly authorization?: SourceAuthorization["Service"] | undefined;
    readonly sql: SqlClient.SqlClient;
    readonly onSuppressed?: (suppression: PullRequestWakeSuppression) => Effect.Effect<void>;
  }) => Effect.Effect<"native" | "exodus" | "suppressed" | "unavailable">;
  readonly combineWakes: (
    wakes: readonly [PullRequestWatchWake, ...ReadonlyArray<PullRequestWatchWake>],
  ) => PullRequestWatchWake | undefined;
  readonly readFactBatch: Effect.Effect<WatchFactBatch | undefined>;
  readonly writeFacts: (
    events: ReadonlyArray<OrchestrationV2DomainEvent>,
    batch: WatchFactBatch,
  ) => Effect.Effect<
    void,
    PullRequestWatchFactWriteError | SqlError | Schema.SchemaError,
    SqlClient.SqlClient
  >;
}

/** @effect-expect-leaking SqlClient */
export class PullRequestWatchPort extends Context.Reference<PullRequestWatchPortShape>(
  "@exodus/server/execution/engine/policy/pullRequestWatchPort",
  {
    defaultValue: () => ({
      classifyTarget: () => Effect.succeed("unavailable"),
      authorizeWake: () => Effect.succeed("unavailable"),
      combineWakes: ([first, ...rest]) => rest.length === 0 ? first : undefined,
      readFactBatch: Effect.undefined,
      writeFacts: () =>
        Effect.fail(
          new PullRequestWatchFactWriteError({ message: "The PR watch fact writer is unavailable." }),
        ),
    }),
  },
) {}

import type { CommandId, ProjectId } from "@exodus/contracts/protocol/identity";
import type { ThreadPullRequestKey } from "@exodus/contracts/workspace";
import * as Context from "effect/Context";
import type * as Schema from "effect/Schema";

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

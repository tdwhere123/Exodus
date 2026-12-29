import { ObservationInstant, type ObservationSubscription } from "@exodus/contracts/observation";
import { NormalizedObservationFactInput } from "@exodus/observation-core/collector";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import type { ObservationCursor, ObservationHistoryGap } from "@exodus/observation-core/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { workspaceEntityKey } from "./workspaceFileChanges.ts";
import {
  WORKSPACE_FILE_FACT_LIMIT,
  buildWorkspaceFileBatch,
  type WorkspaceFileEntityState,
} from "./workspaceFileSource.ts";
import type { WorkspaceFileObservationReads } from "./workspaceFileWatchReads.ts";
import type { resolveWorkspaceFileWatchRoot } from "./workspaceFileWatchRoot.ts";

const decodeFact = Schema.decodeUnknownOption(NormalizedObservationFactInput);

export const historyGap = (
  reason: string,
  now: ObservationInstant,
  from: ObservationInstant | null,
): ObservationHistoryGap => ({
  reason,
  gapFromAt: from,
  gapThroughAt: now,
  detectedAt: now,
});

export const observedNow = Effect.fn("WorkspaceFileWatch.observedNow")(function* () {
  return ObservationInstant.make(DateTime.formatIso(yield* DateTime.now));
});

export const commitChanges = Effect.fn("WorkspaceFileWatch.commit")(function* (
  reads: WorkspaceFileObservationReads,
  input: {
    readonly subscription: ObservationSubscription;
    readonly cursor: ObservationCursor | null;
    readonly facts: ReadonlyArray<NormalizedObservationFactInput>;
    readonly offlineBatch?: string;
    readonly selfWrites: ReadonlyArray<WorkspaceFileEntityState>;
    readonly baselineEntities: ReadonlyArray<WorkspaceFileEntityState>;
    readonly replacesBaseline: boolean;
    readonly isCurrent: () => boolean;
    readonly authorizeInTx: Effect.Success<
      ReturnType<typeof resolveWorkspaceFileWatchRoot>
    >["authorizeInTx"];
    readonly gap: ObservationHistoryGap | null;
  },
) {
  const sink = yield* ObservationFactSink;
  const sql = yield* SqlClient.SqlClient;
  const now = yield* observedNow();
  const live = yield* reads.readSubscription(input.subscription.subscriptionId);
  if (live?.status !== "active" || live.version !== input.subscription.version) return input.cursor;
  const accepted: NormalizedObservationFactInput[] = [];
  let rejected = 0;
  for (const fact of input.facts) {
    if (decodeFact(fact)._tag === "Some") accepted.push(fact);
    else rejected += 1;
  }
  const gap =
    rejected === 0 || input.gap !== null || (input.cursor?.historyGap ?? null) !== null
      ? input.gap
      : historyGap(
          "observation fact exceeded collector limits",
          now,
          input.cursor?.syncedAt ?? null,
        );
  const entities = input.replacesBaseline ? input.baselineEntities : input.selfWrites;
  const baseline =
    entities.length === 0 && !input.replacesBaseline
      ? undefined
      : {
          baselineId: `workspace-files:${input.subscription.subscriptionId}:${now}`,
          capturedAt: now,
          replacesPriorBaseline: input.replacesBaseline,
          entities: entities
            .filter((state) => state.relativePath.length > 0)
            .map((state) => ({
              entityKey: workspaceEntityKey(state.relativePath),
              observedAt: now,
              state,
            })),
        };
  if (accepted.length === 0 && baseline === undefined && gap === null) return input.cursor;
  let cursor = input.cursor;
  const chunks: NormalizedObservationFactInput[][] = accepted.length === 0 ? [[]] : [];
  for (let index = 0; index < accepted.length; index += WORKSPACE_FILE_FACT_LIMIT) {
    chunks.push(accepted.slice(index, index + WORKSPACE_FILE_FACT_LIMIT));
  }
  // Do not checkpoint the final inventory before its last page of facts is durable.
  // On restart the preceding inventory allows the remaining observations to be rebuilt;
  // already committed pages keep their original dedupe keys.
  const baselinePage = input.replacesBaseline ? chunks.length - 1 : 0;
  for (const [index, facts] of chunks.entries()) {
    const page = sink.commit(
      {
        ...buildWorkspaceFileBatch({
          subscriptionId: input.subscription.subscriptionId,
          cursor,
          now,
          facts,
          ...(index === baselinePage && baseline !== undefined ? { baseline } : {}),
          gap: index === 0 ? gap : (cursor?.historyGap ?? null),
        }),
        ...(input.offlineBatch === undefined ? {} : { offlineBatch: input.offlineBatch }),
      },
      cursor?.version ?? null,
    );
    // Each page has its own durable cursor. A later page cannot use the first
    // page's grant or the session state from before waiting for the writer.
    const receipt = yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* input.authorizeInTx;
        if (!input.isCurrent()) return;
        return yield* page;
      }),
    );
    if (!receipt) break;
    cursor = receipt.cursor;
  }
  return cursor;
});

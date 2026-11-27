import { BUILTIN_OBSERVATION_SOURCE_KINDS } from "@exodus/observation-core/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { recordObservationThroughSinkInTx } from "../../exodus/observation/core/observationCommit.ts";
import { matchesWorkflowSubscriptionAuthority } from "../../exodus/observation/core/workflowMilestoneFacts.ts";
import {
  createSubscriptionInTx,
  readCursorInTx,
  readSubscriptionInTx,
} from "../../exodus/observation/observationStore.ts";
import { standingOf, type WorkflowForge } from "../../workflows/WorkflowForge.ts";
import { StepReferences } from "../../workflows/runReferences.ts";
import { WorkflowInputError } from "../../workflows/Workflows.ts";
import type { ReferenceInput } from "../../workflows/WorkflowStore.ts";
import {
  parsePullRequestWait,
  pullRequestWaitSubscriptionId,
} from "../../workflows/observation/pullRequestFeedWait.ts";

interface PendingWatch {
  readonly runId: string;
  readonly name: string;
  readonly watchJson: string;
}

export function makeWorkflowWaitCollector(forge: WorkflowForge["Service"]) {
  const attempted = new Map<ReturnType<typeof pullRequestWaitSubscriptionId>, number>();
  const collect = Effect.fn("WorkflowWaitCollector.collect")(function* (row: PendingWatch) {
    const watch = parsePullRequestWait(row.watchJson);
    if (watch === null) return;
    const sql = yield* SqlClient.SqlClient;
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    const at = DateTime.formatIso(now);
    const { runId, name } = row;
    const subscriptionId = pullRequestWaitSubscriptionId(runId, name);
    const cursor = yield* readCursorInTx(subscriptionId);
    const last = Math.max(attempted.get(subscriptionId) ?? -Infinity,
      cursor === undefined ? -Infinity : Date.parse(cursor.lastSyncAt));
    if (nowMs - last < 60_000) return;
    attempted.set(subscriptionId, nowMs);
    const references: ReferenceInput[] = [];
    const detail = yield* forge.pullRequests.read(watch.pullRequest).pipe(
      Effect.provideService(StepReferences, {
        note: (value) => Effect.sync(() => { references.push(value); }),
      }),
    );
    const sourceKind = BUILTIN_OBSERVATION_SOURCE_KINDS.pullRequest;
    const { projectId } = detail;
    const reference = references.at(-1);
    yield* sql.withTransaction(Effect.gen(function* () {
      const [active] = yield* sql`
        SELECT 1 FROM workflow_waits w JOIN workflow_runs r USING (run_id)
        WHERE w.run_id = ${runId} AND w.name = ${name}
          AND w.watch_json = ${row.watchJson} AND w.signalled_at IS NULL
          AND r.status = 'waiting' AND r.ended_at IS NULL
      `;
      if (active === undefined) return;
      const authority = {
        sourceKind, targetKey: detail.url, credentialScopeKey: projectId,
        filterDigest: "workflow-wait", ownerKind: "project", ownerId: projectId,
        projectId, exclusiveBotId: null,
      } as const;
      const stored = yield* readSubscriptionInTx(subscriptionId);
      if (stored !== undefined && !matchesWorkflowSubscriptionAuthority(stored, authority)) {
        return yield* new WorkflowInputError({
          problem: "The pull request wait subscription does not match its host authority.",
        });
      }
      if (stored !== undefined && stored.status !== "active") return;
      const sub = stored ?? (yield* createSubscriptionInTx({
        ...authority, subscriptionId, schedule: null, nextDueAt: null,
        status: "active", createdAt: at, updatedAt: at,
      }));
      yield* recordObservationThroughSinkInTx({
        subscription: sub, sourceKind, now: at, cursorValue: at,
        fact: {
          dedupeKey: at, occurredAt: at, receivedAt: at,
          summary: `Pull request #${detail.number} standing`,
          payload: {
            standing: standingOf(detail),
            ...(reference === undefined ? {} : {
              reference: {
                kind: reference.kind, key: reference.key, address: reference.address,
                title: reference.title, url: reference.url ?? null, state: reference.state ?? null,
              },
            }),
          },
        },
        coverage: {
          coverageMode: "latest_snapshot", coveredFromAt: at, coveredThroughAt: at,
          historyGap: null,
        },
      });
    }));
  });

  return Effect.fn("WorkflowWaitCollector.collectOpen")(function* () {
    const sql = yield* SqlClient.SqlClient;
    const watches = yield* sql<PendingWatch>`
      SELECT w.run_id AS runId, w.name, w.watch_json AS watchJson
      FROM workflow_waits w JOIN workflow_runs r USING (run_id)
      WHERE w.watch_json IS NOT NULL AND w.signalled_at IS NULL
        AND r.status = 'waiting' AND r.ended_at IS NULL
      ORDER BY w.opened_at
    `;
    const open = new Set(watches.map(({ runId, name }) => pullRequestWaitSubscriptionId(runId, name)));
    for (const id of attempted.keys()) {
      if (!open.has(id)) attempted.delete(id);
    }
    yield* Effect.forEach(watches, (watch) => collect(watch).pipe(
      Effect.catch((error) => Effect.logWarning("Workflow pull request collection failed", {
        runId: watch.runId, step: watch.name, error,
      })),
    ), { discard: true });
  });
}

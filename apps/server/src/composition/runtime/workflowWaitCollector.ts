import { ProjectId } from "@exodus/contracts/protocol/identity";
import type { ObservationSubscription } from "@exodus/contracts/observation";
import { BUILTIN_OBSERVATION_SOURCE_KINDS } from "@exodus/observation-core/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { recordObservationThroughSinkInTx } from "../../observation/fact-sink/observationCommit.ts";
import { matchesWorkflowSubscriptionAuthority } from "../../observation/fact-sink/workflowMilestoneFacts.ts";
import {
  createSubscriptionInTx,
  readCursorInTx,
  readSubscriptionInTx,
} from "../../observation/truth/observationStore.ts";
import { ProjectService } from "../../workspace/project/store/ProjectService.ts";
import { sourceControlDefinitions } from "../drivers/sourceControlDefinitions.ts";
import { threadPullRequestKeysEqual } from "../../workspace/source-control/forge/threadPullRequests.ts";
import {
  standingOf,
  type PullRequestAddress,
  type WorkflowForge,
} from "../../workflow/observation/WorkflowForge.ts";
import { isProjectPath } from "../../workflow/definition/options.ts";
import { StepReferences } from "../../workflow/step/runReferences.ts";
import { WorkflowInputError } from "../../workflow/run/Workflows.ts";
import type { ReferenceInput } from "../../workflow/run/WorkflowStore.ts";
import {
  parsePullRequestWait,
  pullRequestWaitSubscriptionId,
  PULL_REQUEST_POLL_MS,
  writePullRequestCheckGrace,
} from "../../workflow/observation/pullRequestFeedWait.ts";

interface PendingWatch {
  readonly runId: string;
  readonly name: string;
  readonly token: string;
  readonly watchJson: string;
}

const sourceKind = BUILTIN_OBSERVATION_SOURCE_KINDS.pullRequest;
const parsePullRequestUrl = (url: string) =>
  sourceControlDefinitions.parseChangeRequestUrl(url)?.link;
const waitAuthority = (projectId: ProjectId, targetKey: string) =>
  ({
    sourceKind,
    targetKey,
    credentialScopeKey: projectId,
    filterDigest: "workflow-wait",
    ownerKind: "project",
    ownerId: projectId,
    projectId,
    exclusiveBotId: null,
  }) as const;

const checkWaitAuthority = Effect.fn("WorkflowWaitCollector.checkAuthority")(function* (
  subscription: ObservationSubscription,
  address: PullRequestAddress,
) {
  const projectId =
    "projectId" in address
      ? address.projectId
      : isProjectPath(address.project)
        ? Option.getOrUndefined(yield* (yield* ProjectService).getByWorkspaceRoot(address.project))
            ?.id
        : ProjectId.make(address.project);
  const expected = "project" in address ? parsePullRequestUrl(address.url) : address;
  const stored = parsePullRequestUrl(subscription.targetKey);
  if (
    projectId === undefined ||
    stored === undefined ||
    expected === undefined ||
    !threadPullRequestKeysEqual(stored, expected) ||
    !matchesWorkflowSubscriptionAuthority(
      subscription,
      waitAuthority(projectId, subscription.targetKey),
    )
  ) {
    return yield* new WorkflowInputError({
      problem: "The pull request wait subscription does not match its host authority.",
    });
  }
});

export function makeWorkflowWaitCollector(forge: WorkflowForge["Service"]) {
  const attempted = new Map<ReturnType<typeof pullRequestWaitSubscriptionId>, number>();
  const collect = Effect.fn("WorkflowWaitCollector.collect")(function* (row: PendingWatch) {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    const nextPoll = nowMs + PULL_REQUEST_POLL_MS;
    const watch = parsePullRequestWait(row.watchJson);
    if (watch === null) return nextPoll;
    const sql = yield* SqlClient.SqlClient;
    const at = DateTime.formatIso(now);
    const { runId, name } = row;
    const subscriptionId = pullRequestWaitSubscriptionId(runId, name);
    const existing = yield* readSubscriptionInTx(subscriptionId);
    if (existing !== undefined) {
      if (existing.status !== "active") return nextPoll;
      yield* checkWaitAuthority(existing, watch.pullRequest);
    }
    const cursor = yield* readCursorInTx(subscriptionId);
    const last = Math.max(
      attempted.get(subscriptionId) ?? -Infinity,
      cursor === undefined ? -Infinity : Date.parse(cursor.lastSyncAt),
    );
    if (nowMs - last < PULL_REQUEST_POLL_MS) return last + PULL_REQUEST_POLL_MS;
    attempted.set(subscriptionId, nowMs);
    const references: ReferenceInput[] = [];
    const detail = yield* forge.pullRequests.read(watch.pullRequest).pipe(
      Effect.provideService(StepReferences, {
        note: (value) =>
          Effect.sync(() => {
            references.push(value);
          }),
      }),
    );
    const { projectId } = detail;
    const reference = references.at(-1);
    yield* sql.withTransaction(
      Effect.gen(function* () {
        const [active] = yield* sql`
        SELECT 1 FROM workflow_waits w JOIN workflow_runs r USING (run_id)
        WHERE w.run_id = ${runId} AND w.name = ${name}
          AND w.token = ${row.token} AND w.watch_json IS NOT NULL AND w.signalled_at IS NULL
          AND r.status = 'waiting' AND r.ended_at IS NULL
      `;
        if (active === undefined) return;
        const authority = waitAuthority(projectId, detail.url);
        const stored = yield* readSubscriptionInTx(subscriptionId);
        if (stored !== undefined && !matchesWorkflowSubscriptionAuthority(stored, authority)) {
          return yield* new WorkflowInputError({
            problem: "The pull request wait subscription does not match its host authority.",
          });
        }
        if (stored !== undefined && stored.status !== "active") return;
        const sub =
          stored ??
          (yield* createSubscriptionInTx({
            ...authority,
            subscriptionId,
            schedule: null,
            nextDueAt: null,
            status: "active",
            createdAt: at,
            updatedAt: at,
          }));
        yield* recordObservationThroughSinkInTx({
          subscription: sub,
          sourceKind,
          now: at,
          cursorValue: at,
          fact: {
            dedupeKey: at,
            occurredAt: at,
            receivedAt: at,
            summary: `Pull request #${detail.number} standing`,
            payload: {
              standing: standingOf(detail),
              ...(detail.headSha === undefined ? {} : { headSha: detail.headSha }),
              ...(reference === undefined
                ? {}
                : {
                    reference: {
                      kind: reference.kind,
                      key: reference.key,
                      address: reference.address,
                      title: reference.title,
                      url: reference.url ?? null,
                      state: reference.state ?? null,
                    },
                  }),
            },
          },
          coverage: {
            coverageMode: "latest_snapshot",
            coveredFromAt: at,
            coveredThroughAt: at,
            historyGap: null,
          },
        });
      }),
    );
    return nextPoll;
  });

  return Effect.fn("WorkflowWaitCollector.collectOpen")(function* () {
    const sql = yield* SqlClient.SqlClient;
    const watches = yield* sql<PendingWatch>`
      SELECT w.run_id AS runId, w.name, w.token, w.watch_json AS watchJson
      FROM workflow_waits w JOIN workflow_runs r USING (run_id)
      WHERE w.watch_json IS NOT NULL AND w.signalled_at IS NULL
        AND r.status = 'waiting' AND r.ended_at IS NULL
      ORDER BY w.opened_at
    `;
    const open = new Set(
      watches.map(({ runId, name }) => pullRequestWaitSubscriptionId(runId, name)),
    );
    for (const id of attempted.keys()) {
      if (!open.has(id)) attempted.delete(id);
    }
    const nextPolls = yield* Effect.forEach(watches, (watch) =>
      collect(watch).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Workflow pull request collection failed", {
            runId: watch.runId,
            step: watch.name,
            error,
          }).pipe(
            Effect.andThen(
              writePullRequestCheckGrace(
                {
                  run_id: watch.runId,
                  name: watch.name,
                  token: watch.token,
                },
                "invalidate",
              ).pipe(Effect.ignore),
            ),
            Effect.andThen(DateTime.now),
            Effect.map((now) =>
              Math.max(
                DateTime.toEpochMillis(now) + 1_000,
                (attempted.get(pullRequestWaitSubscriptionId(watch.runId, watch.name)) ??
                  DateTime.toEpochMillis(now)) + PULL_REQUEST_POLL_MS,
              ),
            ),
          ),
        ),
      ),
    );
    return nextPolls.reduce((earliest, next) => Math.min(earliest, next), Infinity);
  });
}

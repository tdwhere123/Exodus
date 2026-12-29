import { issueReference, noteFor } from "../step/runReferences.ts";
import {
  pullRequestReferenceOf,
  readOpenedPullRequests,
  type Issue,
  type PullRequest,
  type WorkflowForge,
} from "./WorkflowForge.ts";
// Observe forge and webhook events. Automation owns the schedule clock.
import {
  EntityVersion,
  ObservationSubscriptionId,
  ProjectId,
  Revision,
} from "@exodus/contracts/protocol/identity";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS as observationKinds,
  type ObservationSourceKind,
} from "@exodus/observation-core/source";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { recordObservationThroughSinkInTx } from "../../observation/fact-sink/observationCommit.ts";
import { matchesWorkflowSubscriptionAuthority } from "../../observation/fact-sink/workflowMilestoneFacts.ts";
import {
  createSubscriptionInTx,
  hasActiveSubscriptionOwnerInTx,
  readActiveSubscriptionInTx,
  readCursorInTx,
  readSubscriptionInTx,
} from "../../observation/truth/observationStore.ts";
import * as ProjectService from "../../workspace/project/store/ProjectService.ts";
import { isProjectPath } from "../definition/options.ts";
import type { OpenedTrigger, ScheduleTrigger, WebhookTrigger } from "../definition/triggers.ts";
import {
  analyzeOpenedPoll,
  initialOpenedCursorCoverage,
  WorkflowInputError,
  type Workflows,
} from "../run/Workflows.ts";
import type { TriggerCursorCoverageInput, WorkflowStore } from "../run/WorkflowStore.ts";
import { readWorkflowRunScope } from "../signal/runScope.ts";
import type { WorkflowAgentAssignment } from "../step/WorkflowAgents.ts";

import { triggerTarget, triggerSubscription } from "./workflowScheduleSubscriptions.ts";
type ObservedTrigger = ScheduleTrigger | WebhookTrigger | OpenedTrigger;
export interface TriggerAdmission {
  readonly checkInTx: Effect.Effect<void, WorkflowInputError, SqlClient.SqlClient>;
}

interface TriggerFact {
  readonly key: string;
  readonly occurredAt: string;
  readonly title: string;
  readonly payload: Schema.Json;
}

const observationCoverage = (coverage: TriggerCursorCoverageInput) => ({
  coverageMode:
    coverage.coverageMode === "history_gap" ? ("latest_snapshot" as const) : coverage.coverageMode,
  coveredFromAt: coverage.coveredFromAt,
  coveredThroughAt: coverage.coveredToAt,
  historyGap:
    coverage.gapReason === null
      ? null
      : {
          reason: coverage.gapReason,
          gapFromAt: coverage.gapFromAt,
          gapThroughAt: coverage.gapToAt,
          detectedAt: coverage.updatedAt,
        },
});

const commitTriggerCoverageInTx = Effect.fn("WorkflowTriggers.commitCoverage")(function* (
  subscriptionId: ObservationSubscriptionId,
  sourceKind: ObservationSourceKind,
  coverage: TriggerCursorCoverageInput,
) {
  const current = yield* readCursorInTx(subscriptionId);
  const version = EntityVersion.make((current?.version ?? 0) + 1);
  const interval = observationCoverage(coverage);
  const batch = {
    subscriptionId,
    sourceKind,
    facts: [],
    nextCursor: {
      ...interval,
      subscriptionId,
      version,
      cursorToken: coverage.watermarkAt,
      syncedAt: coverage.updatedAt,
    },
    coverageInterval: {
      ...interval,
      subscriptionId,
      cursorVersion: Revision.make(version),
      intervalOrdinal: 0,
      recordedAt: coverage.updatedAt,
    },
  } as const;
  const sink = yield* Effect.serviceOption(ObservationFactSink);
  if (Option.isNone(sink)) {
    return yield* new WorkflowInputError({
      problem: "Observation fact sink is not available.",
    });
  }
  return yield* sink.value.commit(batch, current?.version ?? null);
});

const recordTriggerObservation = Effect.fn("WorkflowTriggers.recordObservation")(function* (
  workflow: string,
  trigger: WebhookTrigger | OpenedTrigger,
  projectId: ProjectId | null,
  coverage: TriggerCursorCoverageInput,
  fact?: TriggerFact,
) {
  const sql = yield* SqlClient.SqlClient;
  const targetKey = triggerTarget(workflow, trigger);
  const subscriptionId = triggerSubscription(targetKey, projectId);
  const sourceKind =
    trigger.kind === "issues"
      ? "issue"
      : trigger.kind === "pullRequests"
        ? "pull_request"
        : trigger.kind;
  const factSourceKind =
    sourceKind === "pull_request" ? observationKinds.pullRequest : observationKinds[sourceKind];
  const authority = {
    sourceKind,
    targetKey,
    credentialScopeKey: projectId === null ? "workflow" : `project:${projectId}`,
    filterDigest: targetKey,
    ownerKind: projectId === null ? "user_private" : "project",
    ownerId: projectId ?? "user",
    projectId,
    exclusiveBotId: null,
  } as const;
  const receivedAt = coverage.updatedAt;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const stored = yield* readSubscriptionInTx(subscriptionId);
      if (stored !== undefined && !matchesWorkflowSubscriptionAuthority(stored, authority)) {
        return yield* new WorkflowInputError({
          problem: "The workflow trigger subscription does not match its host authority.",
        });
      }
      if (stored !== undefined && stored.status !== "active") return false;
      if (!(yield* hasActiveSubscriptionOwnerInTx(authority))) return false;
      const subscription =
        stored ??
        (yield* createSubscriptionInTx({
          ...authority,
          subscriptionId,
          schedule: null,
          nextDueAt: null,
          status: "active",
          createdAt: receivedAt,
          updatedAt: receivedAt,
        }));
      // A pause or revocation between fact commit and run creation must win.
      const checkInTx: TriggerAdmission["checkInTx"] = Effect.gen(function* () {
        const current = yield* readActiveSubscriptionInTx(
          subscriptionId,
          subscription.version,
        ).pipe(
          Effect.mapError(
            () => new WorkflowInputError({ problem: "Could not verify trigger subscription." }),
          ),
        );
        if (!current || !matchesWorkflowSubscriptionAuthority(current, authority))
          return yield* new WorkflowInputError({
            problem: "Workflow trigger subscription changed before admission.",
          });
      });
      const commitCoverage = commitTriggerCoverageInTx(subscriptionId, factSourceKind, coverage);
      if (fact === undefined) {
        yield* commitCoverage;
        return { checkInTx };
      }
      const result = yield* recordObservationThroughSinkInTx({
        subscription,
        sourceKind: factSourceKind,
        now: receivedAt,
        cursorValue: coverage.watermarkAt,
        fact: {
          dedupeKey: fact.key,
          occurredAt: fact.occurredAt,
          receivedAt,
          summary: fact.title.trim().slice(0, 256) || "Workflow trigger",
          payload: fact.payload,
        },
        coverage: observationCoverage(coverage),
        notificationView: true,
      });
      if (result.kind === "duplicate" && trigger.kind !== "webhook") yield* commitCoverage;
      return { checkInTx };
    }),
  );
});

export const makeTriggerAccounting = Effect.fn("WorkflowTriggers.makeAccounting")(function* (
  store: WorkflowStore["Service"],
  definitions: ReadonlyMap<
    string,
    {
      readonly triggers: ReadonlyArray<ObservedTrigger>;
      readonly agent?: WorkflowAgentAssignment | undefined;
    }
  >,
) {
  const sql = yield* SqlClient.SqlClient;
  const factSink = yield* Effect.serviceOption(ObservationFactSink);
  const projects = Option.getOrUndefined(
    yield* Effect.serviceOption(ProjectService.ProjectService),
  );
  const enabled =
    (yield* sql`
    SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'exodus_observation_subscriptions'
  `).length > 0;
  const projectIdOf = Effect.fn("WorkflowTriggers.projectId")(function* (project: string) {
    if (!isProjectPath(project)) return ProjectId.make(project);
    const found =
      projects === undefined ? Option.none() : yield* projects.getByWorkspaceRoot(project);
    return Option.isSome(found) && found.value.deletedAt === null ? found.value.id : undefined;
  });

  const baseContext = Context.make(SqlClient.SqlClient, sql).pipe(
    Context.add(SqlClient.SafeIntegers, false),
  );
  const observationContext = Option.isSome(factSink)
    ? Context.add(baseContext, ObservationFactSink, factSink.value)
    : baseContext;

  const record = Effect.fn("WorkflowTriggers.record")(function* (
    workflow: string,
    trigger: WebhookTrigger | OpenedTrigger,
    coverage: TriggerCursorCoverageInput,
    fact?: TriggerFact,
  ) {
    if (!enabled) return { checkInTx: Effect.void };
    const projectId = "project" in trigger ? yield* projectIdOf(trigger.project) : null;
    if (projectId === undefined) {
      return yield* new WorkflowInputError({
        problem: "The workflow trigger's project could not be resolved.",
      });
    }
    return yield* recordTriggerObservation(workflow, trigger, projectId, coverage, fact).pipe(
      Effect.provideContext(observationContext),
    );
  });

  const recordPolled = (...args: Parameters<typeof record>) =>
    record(...args).pipe(
      Effect.catch((error) =>
        Effect.as(
          Effect.logWarning("Could not record a workflow trigger observation", {
            workflow: args[0],
            error,
          }),
          false as const,
        ),
      ),
    );
  return {
    record,
    recordPolled,
    ownsDirectTrigger: Effect.fn("WorkflowTriggers.ownsDirectTrigger")(function* (
      workflow: string,
      triggers: ReadonlyArray<ObservedTrigger>,
      subscriptionId: string,
    ) {
      for (const trigger of triggers) {
        if (trigger.kind === "schedule") continue;
        const project = "project" in trigger ? yield* projectIdOf(trigger.project) : null;
        if (
          project !== undefined &&
          triggerSubscription(triggerTarget(workflow, trigger), project) === subscriptionId
        )
          return true;
      }
      return false;
    }),
    runScope: (runId: string) =>
      readWorkflowRunScope(runId, store, definitions, (project) =>
        projectIdOf(project).pipe(Effect.orElseSucceed(() => undefined)),
      ),
  };
});

const LOOK_EVERY = Duration.minutes(1);
const LOOK_AT_MOST = 100;

/** Issues and PRs share admitted-run accounting, but keep their own page coverage contracts. */
export function makeOpenedTriggerSweep(input: {
  readonly store: WorkflowStore["Service"];
  readonly definitions: ReadonlyArray<{
    readonly name: string;
    readonly triggers: ReadonlyArray<ObservedTrigger>;
  }>;
  readonly recordPolled: Effect.Success<ReturnType<typeof makeTriggerAccounting>>["recordPolled"];
  readonly start: (
    ...args: [...Parameters<Workflows["Service"]["start"]>, TriggerAdmission]
  ) => ReturnType<Workflows["Service"]["start"]>;
  readonly forge: WorkflowForge["Service"];
  readonly record: Effect.Success<ReturnType<typeof makeTriggerAccounting>>["record"];
}) {
  const { store, definitions, forge, recordPolled, record, start } = input;
  // Trackers and hosts count requests, and nothing here is in that much of a hurry.
  const lookedAt = new Map<string, number>();

  const turnedDown = new Set<string>();
  const millisOf = (at: string) =>
    Option.match(DateTime.make(at), { onNone: () => undefined, onSome: DateTime.toEpochMillis });
  /**
   * Start a run for each issue or pull request opened since the trigger last looked. The first
   * look only notes the time, so a workflow never starts on everything that was already there.
   */
  return Effect.gen(function* () {
    const now = yield* DateTime.now;
    const nowIso = DateTime.formatIso(now);
    for (const definition of definitions) {
      for (const trigger of definition.triggers) {
        if (trigger.kind !== "issues" && trigger.kind !== "pullRequests") continue;
        const id = `${definition.name}/${trigger.id}`;
        const saved = yield* store.triggerCursor(id);
        const at = DateTime.toEpochMillis(now);
        // GitHub emits creation timestamps to whole seconds. Keep the boundary second
        // inclusive: a PR appearing later in that second must still match the next scan.
        const openedAt =
          trigger.kind === "pullRequests"
            ? DateTime.formatIso(DateTime.makeUnsafe(Math.floor(at / 1000) * 1000))
            : nowIso;
        if (saved === undefined) {
          lookedAt.set(id, at);
          const coverage = initialOpenedCursorCoverage(openedAt);
          if (!(yield* recordPolled(definition.name, trigger, coverage))) continue;
          yield* store.triggerSet(id, openedAt, coverage);
          continue;
        }
        const last = lookedAt.get(id);
        if (last !== undefined && at - last < Duration.toMillis(LOOK_EVERY)) continue;
        lookedAt.set(id, at);
        const prior = millisOf(saved.at) ?? at;
        const sinceMillis =
          trigger.kind === "pullRequests" ? Math.floor(prior / 1000) * 1000 : prior;
        const since =
          trigger.kind === "pullRequests"
            ? DateTime.formatIso(DateTime.makeUnsafe(sinceMillis))
            : saved.at;
        const throughAt = saved.openedScan?.throughAt ?? (openedAt < since ? since : openedAt);
        const found =
          trigger.kind === "issues"
            ? forge.issues
                .list({
                  project: trigger.project,
                  // Closed again before this look, it was still opened.
                  state: "all",
                  sort: "created",
                  limit: LOOK_AT_MOST,
                  labels: trigger.labels,
                  query: trigger.query,
                })
                .pipe(Effect.map((entries) => ({ entries, incomplete: undefined, after: null })))
            : readOpenedPullRequests(
                forge.pullRequests,
                trigger.project,
                trigger.query,
                sinceMillis,
                Date.parse(throughAt),
                saved.openedScan?.after ?? null,
                LOOK_AT_MOST,
              );
        yield* found.pipe(
          Effect.flatMap(
            Effect.fnUntraced(function* ({
              entries,
              incomplete,
              after,
            }: {
              entries: ReadonlyArray<Issue | PullRequest>;
              incomplete: boolean | undefined;
              after: string | null;
            }) {
              const analysis = analyzeOpenedPoll(
                entries,
                since,
                sinceMillis,
                nowIso,
                LOOK_AT_MOST,
                incomplete,
              );
              if (analysis.saturated) {
                yield* Effect.logWarning(
                  "Workflow trigger could not prove full coverage of newly opened items",
                  { trigger: id, read: entries.length },
                );
              }
              if (analysis.fresh.length === 0 && trigger.kind === "issues") {
                if (!(yield* record(definition.name, trigger, analysis.emptyCoverage))) return;
                yield* store.triggerSet(id, since, analysis.emptyCoverage);
                return;
              }
              for (const { entry, created } of analysis.fresh) {
                // The key is the address, so an issue seen twice is still one run. One the
                // workflow turns down is passed over, so it does not hold back the ones after it.
                const key = `trigger:${id}:${entry.url}`;
                const createdIso = DateTime.formatIso(DateTime.makeUnsafe(created));
                const coverage = analysis.coverageFor(createdIso);
                const recorded = yield* record(definition.name, trigger, coverage, {
                  key,
                  occurredAt: createdIso,
                  title: typeof entry.title === "string" ? entry.title : "",
                  payload: { url: entry.url },
                });
                if (!recorded) return;
                if (
                  !turnedDown.has(key) &&
                  (yield* store.runByKey(definition.name, key)) === undefined
                ) {
                  yield* start(definition.name, entry, { idempotencyKey: key }, recorded).pipe(
                    // What started the run is the first thing it touched.
                    Effect.flatMap(({ runId }) =>
                      noteFor(
                        store,
                        runId,
                        null,
                        "tracker" in entry
                          ? issueReference(entry, entry)
                          : pullRequestReferenceOf(entry, entry),
                      ),
                    ),
                    Effect.catchTags({
                      WorkflowInputError: (error) =>
                        Effect.andThen(
                          Effect.sync(() => turnedDown.add(key)),
                          Effect.logWarning("A workflow turned down an item it was started on", {
                            trigger: id,
                            item: entry.url,
                            error,
                          }),
                        ),
                    }),
                  );
                }
                if (trigger.kind === "issues")
                  yield* store.triggerSet(id, coverage.watermarkAt, coverage);
              }
              if (trigger.kind === "pullRequests") {
                // Only after all witnessed items were admitted can a provider continuation advance.
                const coverage =
                  incomplete === false
                    ? { ...analysis.emptyCoverage, watermarkAt: throughAt, coveredToAt: throughAt }
                    : analysis.emptyCoverage;
                if (!(yield* record(definition.name, trigger, coverage))) return;
                yield* store.triggerSet(
                  id,
                  coverage.watermarkAt,
                  coverage,
                  after === null ? undefined : { throughAt, after },
                );
              }
            }),
          ),
          Effect.catch((error) =>
            Effect.logWarning("A workflow could not look for new work", { trigger: id, error }),
          ),
        );
      }
    }
  }).pipe(Effect.withSpan("Workflows.fireOpened"));
}

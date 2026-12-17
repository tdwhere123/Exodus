// Workflow trigger observation accounting and schedule cursor coverage.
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

import {
  isMissedFixedTimeRun,
  nextScheduledRunAt,
} from "../../host/perception/scheduleClockPrimitives.ts";
import { recordObservationThroughSinkInTx } from "../../observation/fact-sink/observationCommit.ts";
import { matchesWorkflowSubscriptionAuthority } from "../../observation/fact-sink/workflowMilestoneFacts.ts";
import {
  createSubscriptionInTx,
  readCursorInTx,
  readSubscriptionInTx,
} from "../../observation/truth/observationStore.ts";
import * as ProjectService from "../../workspace/project/store/ProjectService.ts";
import { isProjectPath } from "../definition/options.ts";
import type { OpenedTrigger, ScheduleTrigger, WebhookTrigger } from "../definition/triggers.ts";
import { WorkflowInputError, type Workflows } from "../run/Workflows.ts";
import type {
  TriggerCoverageMode,
  TriggerCursorCoverageInput,
  WorkflowStore,
} from "../run/WorkflowStore.ts";
import { readWorkflowRunScope } from "../signal/runScope.ts";
import type { WorkflowAgentAssignment } from "../step/WorkflowAgents.ts";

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

const triggerTarget = (workflow: string, trigger: ObservedTrigger) =>
  JSON.stringify([workflow, trigger.kind, trigger.kind === "webhook" ? trigger.name : trigger.id]);
const triggerSubscription = (target: string, projectId: ProjectId | null) =>
  ObservationSubscriptionId.make(JSON.stringify([target, projectId]));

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
  trigger: ObservedTrigger,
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
      const subscription =
        stored ??
        (yield* createSubscriptionInTx({
          ...authority,
          subscriptionId,
          schedule:
            trigger.kind === "schedule"
              ? {
                  ...trigger.schedule,
                  ...("weekdays" in trigger.schedule && trigger.schedule.weekdays !== undefined
                    ? { weekdays: [...trigger.schedule.weekdays] }
                    : {}),
                }
              : null,
          // The workflow sweep already owns due processing for this subscription.
          nextDueAt: null,
          status: "active",
          createdAt: receivedAt,
          updatedAt: receivedAt,
        }));
      // A pause or revocation between fact commit and run creation must win.
      const checkInTx: TriggerAdmission["checkInTx"] = Effect.gen(function* () {
        const current = yield* readSubscriptionInTx(subscriptionId).pipe(
          Effect.mapError(
            () => new WorkflowInputError({ problem: "Could not verify trigger subscription." }),
          ),
        );
        if (
          current?.status !== "active" ||
          current.version !== subscription.version ||
          !matchesWorkflowSubscriptionAuthority(current, authority)
        )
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
    trigger: ObservedTrigger,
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
    ownsSubscription: Effect.fn("WorkflowTriggers.ownsSubscription")(function* (
      workflow: string,
      triggers: ReadonlyArray<ObservedTrigger>,
      subscriptionId: string,
    ) {
      for (const trigger of triggers) {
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

const scheduleCursorCoverage = (
  schedule: ScheduleTrigger["schedule"],
  now: DateTime.Zoned,
  due: string | undefined,
  missedFixed: boolean,
): { readonly nextUtc: string; readonly coverage: TriggerCursorCoverageInput } | undefined => {
  const next = nextScheduledRunAt(schedule, now);
  if (next === null) return undefined;
  const nextUtc = DateTime.formatIso(DateTime.toUtc(next));
  const nowUtc = DateTime.formatIso(DateTime.toUtc(now));
  const build = (
    coverageMode: TriggerCoverageMode,
    gapReason: string | null,
    coveredFromAt: string,
    coveredToAt: string,
    gapFromAt: string | null = null,
    gapToAt: string | null = null,
  ): TriggerCursorCoverageInput => ({
    watermarkAt: nextUtc,
    coverageMode,
    gapReason,
    coveredFromAt,
    coveredToAt,
    gapFromAt,
    gapToAt,
    observedCount: null,
    updatedAt: nowUtc,
  });
  if (due === undefined)
    return { nextUtc, coverage: build("latest_snapshot", null, nowUtc, nowUtc) };
  if (missedFixed) {
    return {
      nextUtc,
      coverage: build("history_gap", "missed_fixed_time_window", nowUtc, nowUtc, due, nowUtc),
    };
  }
  const dueAt = DateTime.makeUnsafe(due);
  const missedIntervals =
    schedule.type === "interval" &&
    DateTime.toEpochMillis(now) - DateTime.toEpochMillis(dueAt) >= schedule.everyMs;
  const firstMissed =
    missedIntervals && schedule.type === "interval"
      ? DateTime.formatIso(
          DateTime.addDuration(DateTime.toUtc(dueAt), Duration.millis(schedule.everyMs)),
        )
      : null;
  return {
    nextUtc,
    coverage: build(
      missedIntervals ? "history_gap" : "full_catchup",
      missedIntervals ? "missed_schedule_intervals" : null,
      due,
      missedIntervals ? due : nowUtc,
      firstMissed,
      missedIntervals ? nowUtc : null,
    ),
  };
};

// Times of day are the server's own, as they are for scheduled tasks.
const localNow = DateTime.withCurrentZoneLocal(DateTime.nowInCurrentZone);

/** Start what each schedule is due for, once, however long ago that was. */
export const makeScheduleTriggerSweep = Effect.fn("Workflows.fireSchedules")(function* (input: {
  readonly store: WorkflowStore["Service"];
  readonly definitions: ReadonlyArray<{
    readonly name: string;
    readonly triggers: ReadonlyArray<ObservedTrigger>;
  }>;
  readonly recordPolled: (
    workflow: string,
    trigger: ObservedTrigger,
    coverage: TriggerCursorCoverageInput,
    fact?: TriggerFact,
  ) => Effect.Effect<false | TriggerAdmission>;
  readonly start: (
    ...args: [...Parameters<Workflows["Service"]["start"]>, TriggerAdmission]
  ) => ReturnType<Workflows["Service"]["start"]>;
}) {
  const now = yield* localNow;
  for (const definition of input.definitions) {
    for (const trigger of definition.triggers) {
      if (trigger.kind !== "schedule") continue;
      const id = `${definition.name}/${trigger.id}`;
      const due = yield* input.store.triggerNext(id);
      const missedFixed =
        due !== undefined && isMissedFixedTimeRun(trigger.schedule, DateTime.makeUnsafe(due), now);
      if (due !== undefined && DateTime.isLessThan(now, DateTime.makeUnsafe(due))) continue;
      const cursor = scheduleCursorCoverage(trigger.schedule, now, due, missedFixed);
      if (cursor === undefined) continue;
      const recorded = yield* input.recordPolled(
        definition.name,
        trigger,
        cursor.coverage,
        due === undefined
          ? undefined
          : {
              key: due,
              occurredAt: due,
              title: "Workflow schedule due",
              payload: { scheduledAt: due },
            },
      );
      if (!recorded) continue;
      if (due !== undefined && !missedFixed) {
        // The key is the time it was due, so a crash before the next line starts no second run.
        const started = yield* input
          .start(
            definition.name,
            { scheduledAt: due },
            { idempotencyKey: `trigger:${id}:${due}` },
            recorded,
          )
          .pipe(
            Effect.as(true),
            Effect.catch((error) =>
              Effect.as(
                Effect.logWarning("A scheduled workflow run did not start", {
                  trigger: id,
                  error,
                }),
                false,
              ),
            ),
          );
        // Not moved past a time it has not started: the next sweep tries that one again.
        if (!started) continue;
      }
      yield* input.store.triggerSet(id, cursor.nextUtc, cursor.coverage);
    }
  }
});

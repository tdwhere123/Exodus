import { ObservationSubscriptionId, type ProjectId } from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { nextScheduledRunAt } from "../../host/perception/scheduleClockPrimitives.ts";
import { matchesWorkflowSubscriptionAuthority } from "../../observation/fact-sink/workflowMilestoneFacts.ts";
import { ScheduleDueHint } from "../../observation/subscription/ScheduleDueHint.ts";
import {
  appendObservationChangeInTx,
  createSubscriptionInTx,
  encodeSchedule,
  readSubscriptionInTx,
} from "../../observation/truth/observationStore.ts";
import type { WorkflowDefinition } from "../definition/workflow.ts";
import type { ScheduleTrigger, WebhookTrigger, OpenedTrigger } from "../definition/triggers.ts";
import { WorkflowInputError } from "../run/Workflows.ts";
type ObservedTrigger = ScheduleTrigger | WebhookTrigger | OpenedTrigger;

export const triggerTarget = (workflow: string, trigger: ObservedTrigger) =>
  JSON.stringify([workflow, trigger.kind, trigger.kind === "webhook" ? trigger.name : trigger.id]);
export const triggerSubscription = (target: string, projectId: ProjectId | null) =>
  ObservationSubscriptionId.make(JSON.stringify([target, projectId]));

export const registerWorkflowSchedules = Effect.fn("WorkflowTriggers.registerSchedules")(function* (
  current: ReadonlyArray<{
    readonly name: string;
    readonly triggers: ReadonlyArray<ObservedTrigger>;
  }>,
) {
  const sql = yield* SqlClient.SqlClient;
  if (
    (yield* sql`SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'exodus_observation_subscriptions'`)
      .length === 0
  )
    return;
  const now = yield* DateTime.withCurrentZoneLocal(DateTime.nowInCurrentZone);
  const nowIso = DateTime.formatIso(DateTime.toUtc(now));
  const targets = new Set<string>();
  yield* sql
    .withTransaction(
      Effect.gen(function* () {
        for (const definition of current) {
          for (const trigger of definition.triggers) {
            if (trigger.kind !== "schedule") continue;
            const targetKey = triggerTarget(definition.name, trigger);
            targets.add(targetKey);
            const subscriptionId = triggerSubscription(targetKey, null);
            const existing = yield* readSubscriptionInTx(subscriptionId);
            const authority = {
              sourceKind: "schedule",
              targetKey,
              credentialScopeKey: "workflow",
              filterDigest: targetKey,
              ownerKind: "user_private",
              ownerId: "user",
              projectId: null,
              exclusiveBotId: null,
            } as const;
            if (
              existing !== undefined &&
              !matchesWorkflowSubscriptionAuthority(existing, authority)
            ) {
              return yield* new WorkflowInputError({
                problem: "Workflow schedule subscription authority changed.",
              });
            }
            // Loading code never resumes a user's paused/deleted source or grants execution.
            if (existing?.status === "deleted" || existing?.status === "revoked") continue;
            if (
              existing !== undefined &&
              existing.schedule !== null &&
              (existing.status !== "active" || existing.nextDueAt !== null)
            )
              continue;
            const next = nextScheduledRunAt(trigger.schedule, now);
            const nextDueAt =
              next === null || existing?.status === "paused"
                ? null
                : DateTime.formatIso(DateTime.toUtc(next));
            const schedule = {
              ...trigger.schedule,
              ...("weekdays" in trigger.schedule && trigger.schedule.weekdays !== undefined
                ? { weekdays: [...trigger.schedule.weekdays] }
                : {}),
            };
            if (existing === undefined) {
              yield* createSubscriptionInTx({
                ...authority,
                subscriptionId,
                schedule,
                nextDueAt,
                status: "active",
                createdAt: nowIso,
                updatedAt: nowIso,
              });
            } else {
              yield* sql`UPDATE exodus_observation_subscriptions
              SET next_due_at = ${nextDueAt}, schedule_json = ${yield* encodeSchedule(schedule)}, updated_at = ${nowIso}, version = version + 1
              WHERE subscription_id = ${subscriptionId} AND version = ${existing.version}`;
              const value = yield* readSubscriptionInTx(subscriptionId);
              if (value !== undefined)
                yield* appendObservationChangeInTx(
                  { kind: "upsert", entity: { entity: "subscription", value } },
                  nowIso,
                );
            }
          }
        }
        const removed = yield* sql<{
          subscriptionId: ObservationSubscriptionId;
          targetKey: string;
        }>`
        SELECT subscription_id AS subscriptionId, target_key AS targetKey
        FROM exodus_observation_subscriptions WHERE credential_scope_key = 'workflow'
          AND source_kind = 'schedule' AND schedule_json IS NOT NULL
      `;
        for (const row of removed) {
          if (targets.has(row.targetKey)) continue;
          // Absence of a host declaration is distinct from a user's collection pause.
          yield* sql`UPDATE exodus_observation_subscriptions SET next_due_at = NULL, schedule_json = NULL,
          status = CASE WHEN status = 'active' THEN 'paused' ELSE status END,
          version = version + 1, updated_at = ${nowIso} WHERE subscription_id = ${row.subscriptionId}`;
          const value = yield* readSubscriptionInTx(row.subscriptionId);
          if (value !== undefined)
            yield* appendObservationChangeInTx(
              { kind: "upsert", entity: { entity: "subscription", value } },
              nowIso,
            );
        }
        const hint = yield* ScheduleDueHint;
        if (hint !== undefined) yield* sql.afterCommit(hint.invalidate);
      }),
    )
    .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
});

/** Only a claimed occurrence of this definition's own source supplies its Tick payload. */
export function scheduledWorkflowInput(
  definition: Pick<WorkflowDefinition, "name" | "triggers">,
  authorization: { readonly subscriptionId?: string; readonly scheduledAt?: string } | undefined,
  input: unknown,
) {
  if (authorization?.scheduledAt === undefined) return input;
  return definition.triggers.some(
    (trigger) =>
      trigger.kind === "schedule" &&
      triggerSubscription(triggerTarget(definition.name, trigger), null) ===
        authorization.subscriptionId,
  )
    ? { scheduledAt: authorization.scheduledAt }
    : input;
}

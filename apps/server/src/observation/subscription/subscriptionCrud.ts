import {
  NonNegativeInt,
  EntityVersion,
  ObservationSubscriptionId,
  Revision,
  type ObservationRuleId,
} from "@exodus/contracts/protocol/identity";
import {
  ObservationSubscription,
  forgeSourceKind,
  type ObservationInstant,
  type ObservationSubscriptionCreateCommand,
  type ObservationSubscriptionDeleteCommand,
  type ObservationSubscriptionPauseCommand,
  type ObservationSubscriptionResumeCommand,
  type ObservationSubscriptionUpdateCommand,
} from "@exodus/contracts/observation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type { RequestId } from "@exodus/contracts/protocol/identity";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS,
  type EnvironmentSourceRegistry,
} from "@exodus/observation-core/source";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import type { NewsSource } from "./newsSource.ts";
import { pinForgeProject, type ForgeBinding, type ForgeSource } from "./forgeSource.ts";
import { ScheduleDueHint } from "./ScheduleDueHint.ts";
import { ObservationPollDueHint } from "../../platform/clock/SchedulerDueHints.ts";
import {
  listActiveSourceDisclosuresInTx,
  revokeSourceDisclosureInTx,
} from "../../access/disclosure/sourceDisclosureStore.ts";
import { nextScheduledRunAt } from "../../host/perception/scheduleClockPrimitives.ts";
import { tombstoneLiveFormalSources } from "../../source/reader/sourceStore.ts";
import {
  readObservationLedgerCursor,
  subscriptionResetReason as resetReason,
} from "../feed/ObservationFeedLive.ts";
import {
  appendObservationChangeInTx,
  createSubscriptionInTx,
  findSharedSubscriptionsInTx,
  notifyObservationCommitted,
  readCursorInTx,
  readObservationRuleInTx,
  readSubscriptionInTx,
  upsertCursorInTx,
  encodeSchedule,
  workflowMilestoneSubscriptionPrefix,
  workflowTriggerSubscriptionPrefixes,
} from "../truth/observationStore.ts";
import {
  privateCollectionPolicy,
  readExternalCollectionGrant,
} from "./externalCollectionAuthority.ts";
import {
  canonicalObservationSourceKind,
  isSupportedObservationSourceKind,
  unsupportedSourceKindError,
} from "./sourceKindSupport.ts";

export type SubscriptionRuleUnbindHook = (
  ruleId: ObservationRuleId,
  reason: string,
  now: ObservationInstant,
  requestId: RequestId,
) => Effect.Effect<
  void,
  | SqlError
  | Schema.SchemaError
  | { readonly _tag: "internal_fault" }
  | { readonly _tag: "target_invalidated" }
  | { readonly _tag: "configuration_unavailable" },
  SqlClient.SqlClient
>;

class SubscriptionDeletionParticipant extends Context.Reference<
  SubscriptionRuleUnbindHook | undefined
>("@exodus/server/observation/subscription/subscriptionCrud/SubscriptionDeletionParticipant", {
  defaultValue: () => undefined,
}) {}

type Registry = EnvironmentSourceRegistry["Service"] | undefined;
const invalidated = { _tag: "target_invalidated" } as const;
const unavailable = { _tag: "configuration_unavailable" } as const;
const decodeSubscription = Schema.decodeUnknownEffect(ObservationSubscription);
const decodeWebhookTarget = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ hookId: Schema.String })),
);
const localNow = DateTime.withCurrentZoneLocal(DateTime.nowInCurrentZone);

function definitionFor(registry: Registry, sourceKind: string) {
  const kind = canonicalObservationSourceKind(sourceKind);
  return registry?.definitions.find((entry) => entry.kind === kind);
}

function admitsSubscription(
  registry: Registry,
  subscription: ObservationSubscription,
  previous?: ObservationSubscription,
): boolean {
  const definition = definitionFor(registry, subscription.sourceKind);
  if (definition?.acceptsConfig?.(subscription) === false) return false;
  return definition?.admitSubscription?.(subscription, previous) !== false;
}

const hostSubscriptionPrefixes = [
  workflowMilestoneSubscriptionPrefix,
  "workflow-milestone:",
  ...workflowTriggerSubscriptionPrefixes,
  "workflow-pull-request:",
  '["scheduled-task",',
  "pull-request-watches:",
];

const isHostSubscription = (id: ObservationSubscriptionId) =>
  hostSubscriptionPrefixes.some((prefix) => id.startsWith(prefix));

function isWorkflowHook(sourceKind: string, targetKey: string): boolean {
  if (canonicalObservationSourceKind(sourceKind) !== BUILTIN_OBSERVATION_SOURCE_KINDS.webhook) {
    return false;
  }
  const config = Option.getOrUndefined(decodeWebhookTarget(targetKey));
  const hookId = config?.hookId ?? targetKey.replace(/^webhook:/, "");
  return hookId.startsWith("wf-");
}

const validateOwnerInTx = Effect.fn("ObservationCrud.validateSubscriptionOwner")(function* (
  sub: Pick<ObservationSubscription, "projectId" | "exclusiveBotId" | "ownerKind" | "ownerId">,
) {
  const sql = yield* SqlClient.SqlClient;
  if (sub.projectId !== null) {
    const [project] = yield* sql`
      SELECT 1 FROM exodus_projects WHERE project_id = ${sub.projectId} AND deleted_at IS NULL
    `;
    if (project === undefined) return yield* Effect.fail(invalidated);
  }
  const botIds = new Set([
    sub.exclusiveBotId,
    sub.ownerKind === "bot_private" ? sub.ownerId : null,
  ]);
  for (const botId of botIds) {
    if (botId === null) continue;
    const [bot] = yield* sql`
      SELECT 1 FROM exodus_bots
      WHERE bot_id = ${botId} AND lifecycle = 'active' AND deletion_barrier_at IS NULL
    `;
    if (bot === undefined) return yield* Effect.fail(invalidated);
  }
  if (sub.ownerKind === "room") {
    const [room] = yield* sql`SELECT 1 FROM exodus_rooms WHERE room_id = ${sub.ownerId}`;
    if (room === undefined) return yield* Effect.fail(invalidated);
  }
});

const firstDueAt = Effect.fn("ObservationCrud.firstDueAt")(function* (
  schedule: ObservationSubscription["schedule"],
) {
  if (schedule === null || schedule.type === "webhook") return null;
  const due = nextScheduledRunAt(schedule, yield* localNow);
  return due === null ? null : DateTime.formatIso(DateTime.toUtc(due));
});

const creationCandidate = Effect.fn("ObservationCrud.creationCandidate")(function* (
  { payload }: CommandEnvelope<typeof ObservationSubscriptionCreateCommand>,
  now: ObservationInstant,
  registry: Registry,
) {
  const subscriptionId = payload.subscriptionId ?? ObservationSubscriptionId.make(uuidV4Unsafe());
  if (isHostSubscription(subscriptionId) || isWorkflowHook(payload.sourceKind, payload.targetKey)) {
    return yield* Effect.fail(invalidated);
  }
  if (!isSupportedObservationSourceKind(payload.sourceKind, registry)) {
    return yield* Effect.fail(unsupportedSourceKindError(payload.sourceKind));
  }
  if ((yield* readSubscriptionInTx(subscriptionId)) !== undefined) {
    return yield* Effect.fail(invalidated);
  }
  const schedule = payload.schedule ?? null;
  const candidate = yield* decodeSubscription({
    ...payload,
    subscriptionId,
    exclusiveBotId: payload.exclusiveBotId ?? null,
    schedule,
    nextDueAt: payload.nextDueAt !== undefined ? payload.nextDueAt : yield* firstDueAt(schedule),
    status: "active",
    version: 1,
    createdAt: now,
    updatedAt: now,
  }).pipe(Effect.mapError(() => unavailable));
  if (!admitsSubscription(registry, candidate)) {
    return yield* Effect.fail(invalidated);
  }
  yield* validateOwnerInTx(candidate);
  if (forgeSourceKind(candidate.sourceKind)) {
    const definition = definitionFor(registry, candidate.sourceKind);
    if (!definition) return yield* Effect.fail(invalidated);
    return { ...candidate, sourceKind: definition.kind };
  }
  return candidate;
});

const matchingSubscription = Effect.fn("ObservationCrud.matchingSubscription")(function* (
  candidate: ObservationSubscription,
  binding: ForgeBinding | undefined,
  exclude?: ObservationSubscriptionId,
) {
  return (yield* findSharedSubscriptionsInTx(candidate, {
    includePaused: true,
    ...(binding && { matchesTarget: binding.matchesTarget }),
  })).find(
    (row) =>
      row.subscriptionId !== exclude &&
      !isHostSubscription(row.subscriptionId) &&
      row.ownerKind === candidate.ownerKind &&
      row.ownerId === candidate.ownerId &&
      row.projectId === candidate.projectId &&
      row.exclusiveBotId === candidate.exclusiveBotId,
  );
});

// Only actual subscription writes affect scheduling. Reuse, replay and rule edits skip this path.
const subscriptionWritten = Effect.fn("ObservationCrud.subscriptionWritten")(function* (
  sub: ObservationSubscription,
) {
  const sql = yield* SqlClient.SqlClient;
  const kind = canonicalObservationSourceKind(sub.sourceKind);
  // Webhooks enter through HTTP. Push drivers still need the collector to remount.
  if (kind !== BUILTIN_OBSERVATION_SOURCE_KINDS.webhook) {
    const hint =
      kind === BUILTIN_OBSERVATION_SOURCE_KINDS.schedule
        ? yield* ScheduleDueHint
        : yield* ObservationPollDueHint;
    if (hint) yield* sql.afterCommit(hint.invalidate);
  }
  yield* sql.afterCommit(notifyObservationCommitted);
});

export const createSubscription = Effect.fn("ObservationCrud.createSubscription")(function* (
  envelope: CommandEnvelope<typeof ObservationSubscriptionCreateCommand>,
  now: ObservationInstant,
  registry: Registry,
  binding?: ForgeBinding,
) {
  const proposed = yield* creationCandidate(envelope, now, registry);
  if (forgeSourceKind(proposed.sourceKind) && !binding) return yield* Effect.fail(invalidated);
  const candidate = binding ? { ...proposed, targetKey: binding.targetKey } : proposed;
  const { payload } = envelope;
  const policy = privateCollectionPolicy(candidate.sourceKind, registry, candidate);
  if (payload.expectedGmailGrantRevision !== undefined && policy === undefined)
    return yield* Effect.fail(invalidated);
  if (policy !== undefined) {
    if (
      candidate.schedule !== null ||
      candidate.nextDueAt !== null ||
      (yield* readExternalCollectionGrant(
        candidate,
        policy,
        payload.expectedGmailGrantRevision,
      )) === null
    ) {
      return yield* Effect.fail(invalidated);
    }
  }
  if (
    policy !== undefined ||
    candidate.sourceKind === "external.news" ||
    forgeSourceKind(candidate.sourceKind)
  ) {
    const existing = yield* matchingSubscription(candidate, binding);
    if (existing !== undefined) {
      if (
        payload.subscriptionId !== undefined &&
        payload.subscriptionId !== existing.subscriptionId
      ) {
        return yield* Effect.fail(invalidated);
      }
      return {
        subscription: existing,
        ...(existing.targetKey !== candidate.targetKey && forgeSourceKind(candidate.sourceKind)
          ? { canonicalForgeTargetKey: candidate.targetKey }
          : {}),
      };
    }
  }
  const subscription = yield* createSubscriptionInTx(candidate);
  yield* subscriptionWritten(subscription);
  return { subscription };
});

const readForMutation = Effect.fn("ObservationCrud.readSubscriptionForMutation")(function* (
  envelope: CommandEnvelope<
    | typeof ObservationSubscriptionUpdateCommand
    | typeof ObservationSubscriptionPauseCommand
    | typeof ObservationSubscriptionResumeCommand
    | typeof ObservationSubscriptionDeleteCommand
  >,
) {
  const sub = yield* readSubscriptionInTx(envelope.payload.subscriptionId);
  if (
    sub === undefined ||
    sub.status === "deleted" ||
    (sub.status === "revoked" && envelope.command !== "observation.subscription.delete")
  ) {
    return yield* Effect.fail(invalidated);
  }
  if (sub.version !== envelope.expectedVersion) {
    return yield* Effect.fail({
      _tag: "version_conflict",
      expectedVersion: envelope.expectedVersion,
      actualVersion: sub.version,
    } as const);
  }
  return sub;
});

// Admission skips this phase on receipt replay. All durable checks still run in the write transaction.
export const prepareSubscriptionTarget = Effect.fn("ObservationCrud.prepareSubscriptionTarget")(
  function* (
    envelope: CommandEnvelope<
      | typeof ObservationSubscriptionCreateCommand
      | typeof ObservationSubscriptionUpdateCommand
      | typeof ObservationSubscriptionResumeCommand
    >,
    news: NewsSource["Service"] | undefined,
    forge: ForgeSource["Service"] | undefined,
    registry: Registry,
  ) {
    let record: ObservationSubscription;
    if (envelope.command === "observation.subscription.create") {
      record = yield* creationCandidate(
        envelope,
        DateTime.formatIso(yield* DateTime.now),
        registry,
      );
    } else {
      const current = yield* readForMutation(envelope);
      record = { ...current, ...envelope.payload };
      if (current.sourceKind === "external.news") {
        if (envelope.command !== "observation.subscription.update") return;
        if (!news) return yield* Effect.fail(unavailable);
        // A new HTML extraction scope can change the target without changing the page URL.
        const before = news.stored(current);
        const after = news.stored(record);
        if (
          record.targetKey === current.targetKey &&
          before &&
          after &&
          !before.listKey &&
          !before.regionKey &&
          !after.listKey &&
          !after.regionKey
        )
          return;
      } else if (!forgeSourceKind(current.sourceKind)) return;
      if (
        isHostSubscription(record.subscriptionId) ||
        !admitsSubscription(registry, record, current)
      )
        return yield* Effect.fail(invalidated);
      yield* validateOwnerInTx(record);
    }
    if (record.sourceKind === "external.news") {
      if (!news || !(yield* news.verify(record))) return yield* Effect.fail(invalidated);
      return;
    }
    const projectCurrent = yield* pinForgeProject(record);
    if (!forge || !projectCurrent) return yield* Effect.fail(invalidated);
    const binding = yield* forge.verify(record);
    if (!binding) return yield* Effect.fail(invalidated);
    return { projectCurrent, binding };
  },
);

const writeSubscriptionInTx = Effect.fn("ObservationCrud.writeSubscription")(function* (
  sub: ObservationSubscription,
  requestId: CommandEnvelope["requestId"],
) {
  const sql = yield* SqlClient.SqlClient;
  const scheduleJson = sub.schedule === null ? null : yield* encodeSchedule(sub.schedule);
  const [updated] = yield* sql`
    UPDATE exodus_observation_subscriptions
    SET target_key = ${sub.targetKey}, credential_scope_key = ${sub.credentialScopeKey},
        filter_digest = ${sub.filterDigest}, schedule_json = ${scheduleJson},
        next_due_at = ${sub.nextDueAt}, status = ${sub.status},
        version = ${sub.version}, updated_at = ${sub.updatedAt}
    WHERE subscription_id = ${sub.subscriptionId} AND version = ${sub.version - 1}
    RETURNING subscription_id
  `;
  if (updated === undefined) return yield* Effect.fail(invalidated);
  yield* appendObservationChangeInTx(
    { kind: "upsert", entity: { entity: "subscription", value: sub } },
    sub.updatedAt,
    requestId,
  );
  yield* subscriptionWritten(sub);
});

const resetCoverageInTx = Effect.fn("ObservationCrud.resetCoverage")(function* (
  { subscriptionId, updatedAt }: ObservationSubscription,
  requestId: CommandEnvelope["requestId"],
) {
  const sql = yield* SqlClient.SqlClient;
  const previous = yield* readCursorInTx(subscriptionId);
  const cursor = {
    subscriptionId,
    cursorValue: null,
    coverageMode: "history_gap",
    coveredFromAt: updatedAt,
    coveredThroughAt: updatedAt,
    gapReason: resetReason,
    lastSyncAt: updatedAt,
    version: EntityVersion.make((previous?.version ?? 0) + 1),
  } as const;
  // Baseline events are immutable. Clear materialized state and record the coverage boundary.
  yield* sql`
    UPDATE exodus_observation_subscriptions
    SET collection_generation = collection_generation + 1
    WHERE subscription_id = ${subscriptionId}
  `;
  yield* sql`DELETE FROM exodus_observation_entities WHERE subscription_id = ${subscriptionId}`;
  yield* sql`DELETE FROM exodus_calendar_checkpoints WHERE subscription_id = ${subscriptionId}`;
  yield* sql`
    INSERT INTO exodus_observation_cursors (
      subscription_id, cursor_value, coverage_mode, covered_from_at, covered_through_at,
      gap_reason, last_sync_at, version
    ) VALUES (
      ${subscriptionId}, NULL, 'history_gap', ${updatedAt}, ${updatedAt},
      ${resetReason}, ${updatedAt}, ${cursor.version}
    )
    ON CONFLICT (subscription_id) DO UPDATE SET
      cursor_value = NULL, coverage_mode = excluded.coverage_mode,
      covered_from_at = excluded.covered_from_at, covered_through_at = excluded.covered_through_at,
      gap_reason = excluded.gap_reason, last_sync_at = excluded.last_sync_at,
      version = excluded.version, coverage_details_json = NULL
  `;
  yield* sql`
    INSERT INTO exodus_observation_coverage_intervals (
      subscription_id, cursor_version, interval_ordinal, coverage_mode,
      covered_from_at, covered_through_at, gap_reason, created_at
    ) VALUES (
      ${subscriptionId}, ${cursor.version}, 0, 'history_gap',
      ${updatedAt}, ${updatedAt}, ${resetReason}, ${updatedAt}
    )
  `;
  yield* appendObservationChangeInTx(
    { kind: "upsert", entity: { entity: "cursor", value: cursor } },
    updatedAt,
    requestId,
  );
  yield* appendObservationChangeInTx(
    {
      kind: "upsert",
      entity: {
        entity: "coverage_interval",
        value: {
          subscriptionId,
          cursorVersion: Revision.make(cursor.version),
          intervalOrdinal: NonNegativeInt.make(0),
          coverageMode: cursor.coverageMode,
          coveredFromAt: updatedAt,
          coveredThroughAt: updatedAt,
          gapReason: resetReason,
          createdAt: updatedAt,
        },
      },
    },
    updatedAt,
    requestId,
  );
});

const pendingListRepair = Effect.fn("ObservationCrud.pendingListRepair")(function* (
  current: ObservationSubscription,
) {
  if (current.sourceKind !== "external.news") return;
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    lastAttemptAt: ObservationInstant;
    lastSuccessAt: ObservationInstant | null;
  }>`
    SELECT last_attempt_at AS lastAttemptAt, last_success_at AS lastSuccessAt
    FROM exodus_observation_collector_backoff WHERE subscription_id = ${current.subscriptionId}
      AND subscription_version = ${current.version} AND failure = 'layout_changed'
  `;
  return row;
});

export const updateSubscription = Effect.fn("ObservationCrud.updateSubscription")(function* (
  envelope: CommandEnvelope<typeof ObservationSubscriptionUpdateCommand>,
  now: ObservationInstant,
  registry: Registry,
  binding?: ForgeBinding,
) {
  const current = yield* readForMutation(envelope);
  const { payload } = envelope;
  if (
    isHostSubscription(current.subscriptionId) ||
    isWorkflowHook(current.sourceKind, current.targetKey) ||
    isWorkflowHook(current.sourceKind, payload.targetKey ?? current.targetKey)
  ) {
    return yield* Effect.fail(invalidated);
  }
  if (!isSupportedObservationSourceKind(current.sourceKind, registry)) {
    return yield* Effect.fail(unsupportedSourceKindError(current.sourceKind));
  }
  const schedule = payload.schedule === undefined ? current.schedule : payload.schedule;
  const nextDueAt =
    payload.nextDueAt !== undefined
      ? payload.nextDueAt
      : current.status === "paused" || payload.schedule === undefined
        ? current.nextDueAt
        : yield* firstDueAt(schedule);
  const proposed = yield* decodeSubscription({
    ...current,
    ...payload,
    schedule,
    nextDueAt,
    version: EntityVersion.make(current.version + 1),
    updatedAt: now,
  }).pipe(Effect.mapError(() => unavailable));
  if (
    forgeSourceKind(current.sourceKind) &&
    (!binding || !definitionFor(registry, current.sourceKind))
  )
    return yield* Effect.fail(invalidated);
  const subscription = binding ? { ...proposed, targetKey: binding.targetKey } : proposed;
  if (current.sourceKind === "external.news" || forgeSourceKind(current.sourceKind)) {
    yield* validateOwnerInTx(subscription);
    if (yield* matchingSubscription(subscription, binding, current.subscriptionId))
      return yield* Effect.fail(invalidated);
  }
  const baselineReset =
    (binding ? !binding.matchesTarget(current) : subscription.targetKey !== current.targetKey) ||
    subscription.credentialScopeKey !== current.credentialScopeKey ||
    subscription.filterDigest !== current.filterDigest ||
    (yield* pendingListRepair(current)) !== undefined;
  if (!admitsSubscription(registry, subscription, current)) return yield* Effect.fail(invalidated);
  const policy =
    privateCollectionPolicy(current.sourceKind, registry, current) ??
    privateCollectionPolicy(subscription.sourceKind, registry, subscription);
  if (policy !== undefined) {
    // Subscription-scoped disclosure is immutable. A different identity must
    // become a new subscription and receive its own explicit read grants.
    if (
      baselineReset ||
      subscription.schedule !== null ||
      subscription.nextDueAt !== null ||
      (yield* readExternalCollectionGrant(subscription, policy)) === null
    ) {
      return yield* Effect.fail(invalidated);
    }
  }
  // A different list or filter at the same address may disclose different
  // articles. Retire subscription grants atomically, leaving pinned revisions alone.
  if (
    current.sourceKind === "external.news" &&
    current.filterDigest !== subscription.filterDigest
  ) {
    const grants = yield* listActiveSourceDisclosuresInTx({
      subscriptionId: current.subscriptionId,
      asOf: now,
    });
    for (const grant of grants) {
      yield* revokeSourceDisclosureInTx({
        disclosureId: grant.disclosureId,
        expectedRevision: grant.revision,
        commandRequestId: envelope.requestId,
        now,
      });
    }
  }
  yield* writeSubscriptionInTx(subscription, envelope.requestId);
  if (baselineReset) yield* resetCoverageInTx(subscription, envelope.requestId);
  return {
    subscription,
    baselineReset,
    coverageBoundaryReason: baselineReset ? resetReason : null,
  };
});

export const setSubscriptionStatus = Effect.fn("ObservationCrud.setSubscriptionStatus")(function* (
  envelope: CommandEnvelope<
    typeof ObservationSubscriptionPauseCommand | typeof ObservationSubscriptionResumeCommand
  >,
  now: ObservationInstant,
  registry: Registry,
) {
  const current = yield* readForMutation(envelope);
  let nextDueAt: ObservationInstant | null = null;
  const repair = yield* pendingListRepair(current);
  if (envelope.command === "observation.subscription.resume") {
    if (repair) return yield* Effect.fail(invalidated);
    if (
      isHostSubscription(current.subscriptionId) &&
      canonicalObservationSourceKind(current.sourceKind) ===
        BUILTIN_OBSERVATION_SOURCE_KINDS.schedule &&
      current.schedule === null
    ) {
      return yield* Effect.fail(invalidated);
    }
    if (!isSupportedObservationSourceKind(current.sourceKind, registry)) {
      return yield* Effect.fail(unsupportedSourceKindError(current.sourceKind));
    }
    yield* validateOwnerInTx(current);
    const policy = privateCollectionPolicy(current.sourceKind, registry, current);
    if (
      policy !== undefined &&
      (current.schedule !== null ||
        current.nextDueAt !== null ||
        envelope.payload.nextDueAt != null ||
        (yield* readExternalCollectionGrant(current, policy)) === null)
    ) {
      return yield* Effect.fail(invalidated);
    }
    nextDueAt =
      envelope.payload.nextDueAt === undefined
        ? (current.nextDueAt ?? (yield* firstDueAt(current.schedule)))
        : envelope.payload.nextDueAt;
  }
  const subscription: ObservationSubscription = {
    ...current,
    status: envelope.command === "observation.subscription.pause" ? "paused" : "active",
    ...(repair
      ? { collection: { ...repair, failure: "layout_changed" as const, retryAt: null } }
      : {}),
    nextDueAt,
    version: EntityVersion.make(current.version + 1),
    updatedAt: now,
  };
  if (
    envelope.command === "observation.subscription.resume" &&
    !admitsSubscription(registry, subscription, current)
  ) {
    return yield* Effect.fail(invalidated);
  }
  // Pausing cannot acknowledge a changed layout. Only a verified edit resets the baseline.
  if (repair) {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE exodus_observation_collector_backoff SET subscription_version = ${subscription.version}
      WHERE subscription_id = ${subscription.subscriptionId} AND subscription_version = ${current.version}`;
  }
  // A deliberate pause withdraws collection. Persist the open gap before
  // changing status so even a restart cannot replay this interval as live edits.
  if (
    subscription.status === "paused" &&
    current.status === "active" &&
    canonicalObservationSourceKind(current.sourceKind) ===
      BUILTIN_OBSERVATION_SOURCE_KINDS.workspaceFiles
  ) {
    const cursor = yield* readObservationLedgerCursor(current.subscriptionId);
    if (cursor?.historyGap?.gapThroughAt !== null)
      yield* upsertCursorInTx({
        subscriptionId: current.subscriptionId,
        cursorValue: cursor?.cursorToken ?? null,
        coverageMode: "history_gap",
        coveredFromAt: cursor?.syncedAt ?? now,
        coveredThroughAt: null,
        gapReason: "Workspace file listener paused",
        lastSyncAt: now,
        expectedVersion: cursor?.version ?? null,
        expectedSubscriptionVersion: current.version,
      }).pipe(Effect.catchTags({ ObservationWriteConflict: () => Effect.fail(invalidated) }));
  }
  yield* writeSubscriptionInTx(subscription, envelope.requestId);
  return { subscription };
});

export const deleteSubscription = Effect.fn("ObservationCrud.deleteSubscription")(function* (
  envelope: CommandEnvelope<typeof ObservationSubscriptionDeleteCommand>,
  now: ObservationInstant,
  onRuleUnboundInTx?: SubscriptionRuleUnbindHook,
) {
  const sql = yield* SqlClient.SqlClient;
  const denyPendingRuleDeliveries = onRuleUnboundInTx ?? (yield* SubscriptionDeletionParticipant);
  const current = yield* readForMutation(envelope);
  const subscription: ObservationSubscription = {
    ...current,
    status: "deleted",
    nextDueAt: null,
    version: EntityVersion.make(current.version + 1),
    updatedAt: now,
  };
  yield* writeSubscriptionInTx(subscription, envelope.requestId);
  yield* tombstoneLiveFormalSources({
    deletedAt: now,
    nativeKind: "environment_event",
    nativeScopeId: subscription.subscriptionId,
  });
  const rows = yield* sql<{ ruleId: ObservationRuleId }>`
    UPDATE exodus_observation_rules
    SET status = 'unbound', pending_proposal_json = NULL, grant_id = NULL,
        grant_revision = NULL, version = version + 1, updated_at = ${now}
    WHERE subscription_id = ${subscription.subscriptionId} AND status NOT IN ('unbound', 'revoked')
    RETURNING rule_id AS ruleId
  `;
  const invalidatedRuleIds = rows.map(({ ruleId }) => ruleId).sort();
  for (const ruleId of invalidatedRuleIds) {
    const rule = yield* readObservationRuleInTx(ruleId);
    if (rule === undefined) return yield* Effect.fail(invalidated);
    yield* appendObservationChangeInTx(
      { kind: "upsert", entity: { entity: "rule", value: rule } },
      now,
      envelope.requestId,
    );
    if (denyPendingRuleDeliveries !== undefined) {
      yield* denyPendingRuleDeliveries(ruleId, "Subscription deleted", now, envelope.requestId);
    }
  }
  return { subscription, invalidatedRuleIds };
});

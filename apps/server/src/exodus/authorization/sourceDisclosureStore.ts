import {
  type BindingId,
  type BotId,
  type CommandEnvelope,
  type CommandError,
  type CommandReceipt,
  type ExecutionCallerContext,
  ExecutionDisclosureRef,
  EXODUS_SOURCE_DISCLOSURE_COMMAND_METHODS,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  Revision,
  SourceDisclosureGrant,
  SourceDisclosureId,
  SourceId,
  type ObservationInstant,
  type SourceRef,
  type WorkItemId,
} from "@exodus/contracts/exodus";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { CommandAdmission } from "../admission/CommandAdmission.ts";
import {
  appendObservationChangeInTx,
  notifyObservationCommitted,
} from "../observation/observationStore.ts";
import { readExecutionSnapshot } from "../runtime/executionSnapshots.ts";
import { readWorkItemInTx } from "../work/workStore.ts";

export const GrantSourceDisclosureCommand = EXODUS_SOURCE_DISCLOSURE_COMMAND_METHODS.grant;
export const RevokeSourceDisclosureCommand = EXODUS_SOURCE_DISCLOSURE_COMMAND_METHODS.revoke;

export const GrantSourceDisclosurePayload = Schema.Struct({
  disclosureId: Schema.optionalKey(SourceDisclosureId),
  targetBotId: BotIdSchema(),
  ruleId: Schema.optionalKey(Schema.NullOr(ObservationRuleId)),
  sourceId: Schema.optionalKey(Schema.NullOr(SourceId)),
  sourceRevision: Schema.optionalKey(Schema.NullOr(Revision)),
  subscriptionId: Schema.optionalKey(Schema.NullOr(ObservationSubscriptionId)),
  expiresAt: Schema.optionalKey(Schema.NullOr(ObservationInstantSchema())),
}).check(
  Schema.makeFilter(
    ({ sourceId, sourceRevision, subscriptionId }) =>
      sourceId !== undefined && sourceId !== null
        ? sourceRevision !== undefined &&
          sourceRevision !== null &&
          (subscriptionId === undefined || subscriptionId === null)
        : (sourceRevision === undefined || sourceRevision === null) &&
          subscriptionId !== undefined &&
          subscriptionId !== null,
    { expected: "exactly one source revision pair or subscription selector" },
  ),
);
export type GrantSourceDisclosurePayload = typeof GrantSourceDisclosurePayload.Type;

export const RevokeSourceDisclosurePayload = Schema.Struct({
  disclosureId: SourceDisclosureId,
});
export type RevokeSourceDisclosurePayload = typeof RevokeSourceDisclosurePayload.Type;

function BotIdSchema() {
  return SourceDisclosureGrant.fields.targetBotId;
}

function ObservationInstantSchema() {
  return SourceDisclosureGrant.fields.createdAt;
}

export const decodeSnapshotDisclosurePins = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      disclosures: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            disclosureId: ExecutionDisclosureRef.fields.disclosureId,
            revision: ExecutionDisclosureRef.fields.revision,
          }),
        ),
      ),
    }),
  ),
);

const decodeDisclosureGrant = Schema.decodeUnknownEffect(SourceDisclosureGrant);
const decodeGrantPayload = Schema.decodeUnknownEffect(GrantSourceDisclosurePayload);
const decodeRevokePayload = Schema.decodeUnknownEffect(RevokeSourceDisclosurePayload);

const invalidated = { _tag: "target_invalidated" } as const;

type DisclosureWriteError = Extract<
  CommandError,
  {
    readonly _tag:
      | "target_invalidated"
      | "version_conflict"
      | "permission_denied"
      | "configuration_unavailable"
      | "internal_fault";
  }
>;

const disclosureColumns = (sql: SqlClient.SqlClient) => sql`
  disclosure_id AS disclosureId,
  target_bot_id AS targetBotId,
  rule_id AS ruleId,
  source_id AS sourceId,
  source_revision AS sourceRevision,
  subscription_id AS subscriptionId,
  expires_at AS expiresAt,
  revoked_at AS revokedAt,
  revision,
  command_request_id AS commandRequestId,
  created_at AS createdAt,
  updated_at AS updatedAt
`;

const resolveNowIso = Effect.fnUntraced(function* (explicit?: ObservationInstant) {
  return (explicit ?? DateTime.formatIso(yield* DateTime.now)) as ObservationInstant;
});

const requireActiveBotInTx = Effect.fn("SourceDisclosureStore.requireActiveBot")(function* (
  botId: BotId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [bot] = yield* sql<{ readonly lifecycle: string; readonly barrier: string | null }>`
    SELECT lifecycle, deletion_barrier_at AS barrier
    FROM exodus_bots
    WHERE bot_id = ${botId}
    LIMIT 1
  `;
  return bot !== undefined && bot.lifecycle === "active" && bot.barrier === null;
});

const readSourceDisclosureInTx = Effect.fn("SourceDisclosureStore.read")(function* (
  disclosureId: SourceDisclosureId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql`
    SELECT ${disclosureColumns(sql)}
    FROM exodus_source_disclosure_grants
    WHERE disclosure_id = ${disclosureId}
    LIMIT 1
  `;
  return row === undefined ? undefined : yield* decodeDisclosureGrant(row).pipe(Effect.orDie);
});

export const listActiveSourceDisclosuresInTx = Effect.fn("SourceDisclosureStore.listActive")(
  function* (filter?: {
    readonly targetBotId?: BotId;
    readonly sourceId?: SourceId;
    readonly subscriptionId?: ObservationSubscriptionId;
    readonly ruleId?: ObservationRuleId;
    readonly asOf?: ObservationInstant;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const asOf = yield* resolveNowIso(filter?.asOf);
    const rows = yield* sql`
      SELECT ${disclosureColumns(sql)}
      FROM exodus_source_disclosure_grants
      WHERE revoked_at IS NULL
        AND (expires_at IS NULL OR expires_at > ${asOf})
        ${filter?.targetBotId === undefined ? sql`` : sql`AND target_bot_id = ${filter.targetBotId}`}
        ${filter?.sourceId === undefined ? sql`` : sql`AND source_id = ${filter.sourceId}`}
        ${
          filter?.subscriptionId === undefined
            ? sql``
            : sql`AND subscription_id = ${filter.subscriptionId}`
        }
        ${filter?.ruleId === undefined ? sql`` : sql`AND rule_id = ${filter.ruleId}`}
      ORDER BY created_at ASC, disclosure_id ASC
    `;
    return yield* Effect.forEach(rows, (row) => decodeDisclosureGrant(row).pipe(Effect.orDie));
  },
);

const validateDisclosureCreateTargetInTx = Effect.fn("SourceDisclosureStore.validateTarget")(
  function* (input: {
    readonly disclosureId: SourceDisclosureId;
    readonly targetBotId: BotId;
    readonly ruleId: ObservationRuleId | null;
    readonly sourceId: SourceId | null;
    readonly sourceRevision: Revision | null;
    readonly subscriptionId: ObservationSubscriptionId | null;
    readonly expiresAt: ObservationInstant | null;
    readonly now: ObservationInstant;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const {
      disclosureId,
      targetBotId,
      ruleId,
      sourceId,
      sourceRevision,
      subscriptionId,
      expiresAt,
      now,
    } = input;
    if (
      (sourceId !== null) !== (sourceRevision !== null) ||
      (sourceId !== null) === (subscriptionId !== null)
    ) {
      return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
    }
    if (expiresAt !== null && expiresAt <= now) return yield* Effect.fail(invalidated);
    if (!(yield* requireActiveBotInTx(targetBotId))) return yield* Effect.fail(invalidated);
    if ((yield* readSourceDisclosureInTx(disclosureId)) !== undefined) {
      return yield* Effect.fail(invalidated);
    }
    if (sourceId !== null && sourceRevision !== null) {
      const [sourceRow] = yield* sql<{
        readonly ownerKind: string;
        readonly revision: number;
        readonly deletedAt: string | null;
      }>`
        SELECT owner_kind AS ownerKind, revision, deleted_at AS deletedAt
        FROM exodus_source_refs WHERE source_id = ${sourceId} LIMIT 1
      `;
      if (
        sourceRow === undefined ||
        sourceRow.deletedAt !== null ||
        sourceRow.ownerKind !== "user_private" ||
        sourceRow.revision !== sourceRevision
      ) {
        return yield* Effect.fail(invalidated);
      }
    } else if (subscriptionId !== null) {
      const [subRow] = yield* sql<{ readonly ownerKind: string; readonly status: string }>`
        SELECT owner_kind AS ownerKind, status
        FROM exodus_observation_subscriptions WHERE subscription_id = ${subscriptionId} LIMIT 1
      `;
      if (
        subRow === undefined ||
        subRow.ownerKind !== "user_private" ||
        (subRow.status !== "active" && subRow.status !== "paused")
      ) {
        return yield* Effect.fail(invalidated);
      }
    }
    if (ruleId !== null) {
      const [ruleRow] = yield* sql<{
        readonly subscriptionId: string;
        readonly botId: string | null;
        readonly status: string;
      }>`
        SELECT subscription_id AS subscriptionId, responsible_bot_id AS botId, status
        FROM exodus_observation_rules WHERE rule_id = ${ruleId} LIMIT 1
      `;
      if (
        ruleRow === undefined ||
        ruleRow.botId !== targetBotId ||
        ruleRow.status === "revoked" ||
        ruleRow.status === "unbound" ||
        (subscriptionId !== null && ruleRow.subscriptionId !== subscriptionId)
      ) {
        return yield* Effect.fail(invalidated);
      }
    }
  },
);

export const createSourceDisclosureInTx = Effect.fn("SourceDisclosureStore.create")(
  function* (input: {
    readonly disclosureId?: SourceDisclosureId;
    readonly targetBotId: BotId;
    readonly ruleId?: ObservationRuleId | null;
    readonly sourceId?: SourceId | null;
    readonly sourceRevision?: Revision | null;
    readonly subscriptionId?: ObservationSubscriptionId | null;
    readonly expiresAt?: ObservationInstant | null;
    readonly commandRequestId: RequestId;
    readonly now?: ObservationInstant;
  }): Effect.fn.Return<
    {
      readonly disclosure: SourceDisclosureGrant;
      readonly changes: ReadonlyArray<never>;
    },
    DisclosureWriteError | SqlError,
    SqlClient.SqlClient
  > {
    const sql = yield* SqlClient.SqlClient;
    const now = yield* resolveNowIso(input.now);
    const disclosureId = input.disclosureId ?? SourceDisclosureId.make(uuidV4Unsafe());
    const ruleId = input.ruleId ?? null;
    const sourceId = input.sourceId ?? null;
    const sourceRevision = input.sourceRevision ?? null;
    const subscriptionId = input.subscriptionId ?? null;
    const expiresAt = input.expiresAt ?? null;

    yield* validateDisclosureCreateTargetInTx({
      disclosureId,
      targetBotId: input.targetBotId,
      ruleId,
      sourceId,
      sourceRevision,
      subscriptionId,
      expiresAt,
      now,
    });

    const candidate = yield* decodeDisclosureGrant({
      disclosureId,
      targetBotId: input.targetBotId,
      ruleId,
      sourceId,
      sourceRevision,
      subscriptionId,
      expiresAt,
      revokedAt: null,
      revision: 1,
      commandRequestId: input.commandRequestId,
      createdAt: now,
      updatedAt: now,
    }).pipe(Effect.mapError(() => ({ _tag: "configuration_unavailable" }) as const));

    yield* sql`
    INSERT INTO exodus_source_disclosure_grants (
      disclosure_id, target_bot_id, rule_id, source_id, source_revision,
      subscription_id, expires_at, revoked_at, revision, command_request_id,
      created_at, updated_at
    ) VALUES (
      ${candidate.disclosureId}, ${candidate.targetBotId}, ${candidate.ruleId},
      ${candidate.sourceId}, ${candidate.sourceRevision}, ${candidate.subscriptionId},
      ${candidate.expiresAt}, NULL, ${candidate.revision}, ${candidate.commandRequestId},
      ${candidate.createdAt}, ${candidate.updatedAt}
    )
  `;

    yield* appendObservationChangeInTx(
      { kind: "upsert", entity: { entity: "disclosure_grant", value: candidate } },
      now,
      input.commandRequestId,
    ).pipe(Effect.mapError(() => ({ _tag: "internal_fault" }) as const));

    return { disclosure: candidate, changes: [] };
  },
);

export const revokeSourceDisclosureInTx = Effect.fn("SourceDisclosureStore.revoke")(
  function* (input: {
    readonly disclosureId: SourceDisclosureId;
    readonly commandRequestId: RequestId;
    readonly expectedRevision?: Revision | null;
    readonly now?: ObservationInstant;
  }): Effect.fn.Return<
    {
      readonly disclosure: SourceDisclosureGrant;
      readonly changed: boolean;
      readonly changes: ReadonlyArray<never>;
    },
    DisclosureWriteError | SqlError,
    SqlClient.SqlClient
  > {
    const sql = yield* SqlClient.SqlClient;
    const now = yield* resolveNowIso(input.now);
    const existing = yield* readSourceDisclosureInTx(input.disclosureId);
    if (existing === undefined) {
      return yield* Effect.fail(invalidated);
    }
    if (
      input.expectedRevision !== undefined &&
      input.expectedRevision !== null &&
      existing.revision !== input.expectedRevision
    ) {
      return yield* Effect.fail({
        _tag: "version_conflict",
        expectedVersion: input.expectedRevision,
        actualVersion: existing.revision,
      } as const);
    }
    if (existing.revokedAt !== null) {
      return { disclosure: existing, changed: false, changes: [] };
    }

    const nextRevision = Revision.make(existing.revision + 1);
    const [row] = yield* sql`
    UPDATE exodus_source_disclosure_grants
    SET revoked_at = ${now},
        revision = ${nextRevision},
        command_request_id = ${input.commandRequestId},
        updated_at = ${now}
    WHERE disclosure_id = ${existing.disclosureId}
      AND revision = ${existing.revision}
      AND revoked_at IS NULL
    RETURNING ${disclosureColumns(sql)}
  `;
    if (row === undefined) {
      return yield* Effect.fail(invalidated);
    }
    const disclosure = yield* decodeDisclosureGrant(row).pipe(Effect.orDie);
    yield* appendObservationChangeInTx(
      { kind: "upsert", entity: { entity: "disclosure_grant", value: disclosure } },
      now,
      input.commandRequestId,
    ).pipe(Effect.mapError(() => ({ _tag: "internal_fault" }) as const));

    return { disclosure, changed: true, changes: [] };
  },
);

export const revokeBotSourceDisclosuresInTx = Effect.fn("SourceDisclosureStore.revokeForBot")(
  function* (targetBotId: BotId, commandRequestId: RequestId, now?: ObservationInstant) {
    const sql = yield* SqlClient.SqlClient;
    const at = yield* resolveNowIso(now);
    const active = yield* listActiveSourceDisclosuresInTx({ targetBotId, asOf: at });
    const revoked: SourceDisclosureGrant[] = [];
    for (const grant of active) {
      const [row] = yield* sql`
        UPDATE exodus_source_disclosure_grants
        SET revoked_at = ${at},
            revision = ${grant.revision + 1},
            command_request_id = ${commandRequestId},
            updated_at = ${at}
        WHERE disclosure_id = ${grant.disclosureId}
          AND revision = ${grant.revision}
          AND revoked_at IS NULL
        RETURNING ${disclosureColumns(sql)}
      `;
      if (row === undefined) continue;
      const updated = yield* decodeDisclosureGrant(row).pipe(Effect.orDie);
      revoked.push(updated);
      yield* appendObservationChangeInTx(
        { kind: "upsert", entity: { entity: "disclosure_grant", value: updated } },
        at,
        commandRequestId,
      ).pipe(Effect.mapError(() => ({ _tag: "internal_fault" }) as const));
    }
    return revoked;
  },
);

export type DisclosureVerificationResult =
  | { readonly decision: "allow"; readonly disclosure: SourceDisclosureGrant }
  | {
      readonly decision: "deny";
      readonly reason:
        | "not_user_private"
        | "source_deleted"
        | "bot_not_active"
        | "disclosure_missing"
        | "disclosure_revoked"
        | "disclosure_expired"
        | "rule_scope_mismatch";
    };

export const verifyLiveSourceDisclosureInTx = Effect.fn("SourceDisclosureStore.verifyLive")(
  function* (input: {
    readonly targetBotId: BotId;
    readonly source: SourceRef;
    readonly ruleId?: ObservationRuleId | null;
    readonly disclosureId?: SourceDisclosureId;
    readonly expectedRevision?: Revision;
    readonly requirePinnedMatch?: boolean;
    readonly now?: ObservationInstant;
  }): Effect.fn.Return<DisclosureVerificationResult, SqlError, SqlClient.SqlClient> {
    if (input.source.owner.kind !== "user_private") {
      return { decision: "deny", reason: "not_user_private" };
    }
    if (input.source.deletedAt !== null) {
      return { decision: "deny", reason: "source_deleted" };
    }
    const now = yield* resolveNowIso(input.now);
    if (!(yield* requireActiveBotInTx(input.targetBotId))) {
      return { decision: "deny", reason: "bot_not_active" };
    }

    const sql = yield* SqlClient.SqlClient;
    const subscriptionSelector =
      input.source.locator.kind === "environment_event"
        ? input.source.locator.subscriptionId
        : null;
    const rows = yield* sql`
      SELECT ${disclosureColumns(sql)}
      FROM exodus_source_disclosure_grants
      WHERE target_bot_id = ${input.targetBotId}
        ${input.disclosureId === undefined ? sql`` : sql`AND disclosure_id = ${input.disclosureId}`}
        AND (
          (source_id = ${input.source.sourceId} AND source_revision = ${input.source.revision})
          ${
            subscriptionSelector === null
              ? sql``
              : sql`OR (
                  subscription_id = ${subscriptionSelector}
                  AND EXISTS (
                    SELECT 1 FROM exodus_observation_subscriptions AS sub
                    WHERE sub.subscription_id = exodus_source_disclosure_grants.subscription_id
                      AND sub.owner_kind = 'user_private'
                      AND sub.status IN ('active', 'paused')
                  )
                )`
          }
        )
      ORDER BY
        CASE WHEN source_id IS NOT NULL THEN 0 ELSE 1 END ASC,
        revision DESC,
        created_at DESC,
        disclosure_id DESC
    `;

    const candidates = yield* Effect.forEach(rows, (row) =>
      decodeDisclosureGrant(row).pipe(Effect.orDie),
    );
    if (candidates.length === 0) {
      return { decision: "deny", reason: "disclosure_missing" };
    }

    let sawRevoked = false;
    let sawExpired = false;
    let sawRuleMismatch = false;
    for (const grant of candidates) {
      if (input.expectedRevision !== undefined && grant.revision !== input.expectedRevision) {
        sawRevoked = true;
        continue;
      }
      if (grant.revokedAt !== null) {
        sawRevoked = true;
        continue;
      }
      if (grant.expiresAt !== null && grant.expiresAt <= now) {
        sawExpired = true;
        continue;
      }
      if (grant.ruleId !== null) {
        if (input.ruleId !== undefined && input.ruleId !== null && grant.ruleId !== input.ruleId) {
          sawRuleMismatch = true;
          continue;
        }
        if (input.ruleId === undefined && input.requirePinnedMatch !== true) {
          sawRuleMismatch = true;
          continue;
        }
        const [ruleRow] = yield* sql<{ readonly status: string }>`
          SELECT status FROM exodus_observation_rules
          WHERE rule_id = ${grant.ruleId} AND responsible_bot_id = ${input.targetBotId}
          LIMIT 1
        `;
        if (ruleRow === undefined || ruleRow.status === "revoked" || ruleRow.status === "unbound") {
          sawRuleMismatch = true;
          continue;
        }
      }
      return { decision: "allow", disclosure: grant };
    }

    if (sawRuleMismatch) return { decision: "deny", reason: "rule_scope_mismatch" };
    if (sawRevoked) return { decision: "deny", reason: "disclosure_revoked" };
    if (sawExpired) return { decision: "deny", reason: "disclosure_expired" };
    return { decision: "deny", reason: "disclosure_missing" };
  },
);

export const dispatchHumanSourceDisclosureCommand = Effect.fn(
  "SourceDisclosureStore.dispatchHuman",
)(function* (
  envelope: CommandEnvelope,
): Effect.fn.Return<CommandReceipt, CommandError, CommandAdmission | SqlClient.SqlClient> {
  const admission = yield* CommandAdmission;
  const receipt = yield* admission.admit(
    envelope,
    Effect.gen(function* () {
      if (envelope.command === GrantSourceDisclosureCommand) {
        const input = yield* decodeGrantPayload(envelope.payload).pipe(
          Effect.mapError(() => ({ _tag: "configuration_unavailable" }) as const),
        );
        if (envelope.expectedVersion !== null) {
          return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
        }
        const created = yield* createSourceDisclosureInTx({
          ...(input.disclosureId === undefined ? {} : { disclosureId: input.disclosureId }),
          targetBotId: input.targetBotId,
          ...(input.ruleId === undefined ? {} : { ruleId: input.ruleId }),
          ...(input.sourceId === undefined ? {} : { sourceId: input.sourceId }),
          ...(input.sourceRevision === undefined ? {} : { sourceRevision: input.sourceRevision }),
          ...(input.subscriptionId === undefined ? {} : { subscriptionId: input.subscriptionId }),
          ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
          commandRequestId: envelope.requestId,
        });
        return {
          value: {
            disclosureId: created.disclosure.disclosureId,
            revision: created.disclosure.revision,
          },
          changes: [],
          effects: [],
        };
      }
      if (envelope.command === RevokeSourceDisclosureCommand) {
        const input = yield* decodeRevokePayload(envelope.payload).pipe(
          Effect.mapError(() => ({ _tag: "configuration_unavailable" }) as const),
        );
        const revoked = yield* revokeSourceDisclosureInTx({
          disclosureId: input.disclosureId,
          commandRequestId: envelope.requestId,
          expectedRevision:
            envelope.expectedVersion === null ? null : Revision.make(envelope.expectedVersion),
        });
        return {
          value: {
            disclosureId: revoked.disclosure.disclosureId,
            revision: revoked.disclosure.revision,
            revokedAt: revoked.disclosure.revokedAt,
          },
          changes: [],
          effects: [],
        };
      }
      return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
    }),
  );
  if (receipt.outcome.kind === "success") {
    yield* notifyObservationCommitted;
  }
  return receipt;
});

const readWorkerPinnedDisclosuresInTx = Effect.fn("SourceDisclosureStore.readWorkerDisclosures")(
  function* (bindingId: BindingId) {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{ readonly snapshotId: string | null }>`
      SELECT COALESCE(
        (SELECT attempt.execution_snapshot_id FROM exodus_work_attempts AS attempt
         WHERE attempt.binding_id = ${bindingId} AND attempt.execution_snapshot_id IS NOT NULL
         ORDER BY attempt.attempt_ordinal DESC LIMIT 1),
        (SELECT snap.snapshot_id FROM exodus_execution_snapshots AS snap
         WHERE snap.binding_id = ${bindingId}
         ORDER BY snap.rowid DESC LIMIT 1)
      ) AS snapshotId
    `;
    if (row === undefined || row.snapshotId === null) return undefined;
    return yield* readExecutionSnapshot({ snapshotId: row.snapshotId as never }).pipe(
      Effect.catchTags({ SchemaError: () => Effect.undefined }),
    );
  },
);

const findMatchingPinnedDisclosure = (
  disclosures: ReadonlyArray<ExecutionDisclosureRef>,
  source: SourceRef,
): ExecutionDisclosureRef | undefined =>
  disclosures.find((entry) =>
    entry.sourceId !== null && entry.sourceRevision !== null
      ? entry.sourceId === source.sourceId && entry.sourceRevision === source.revision
      : source.locator.kind === "environment_event" &&
        entry.subscriptionId !== null &&
        entry.subscriptionId === source.locator.subscriptionId,
  );

export const verifyCallerUserPrivateDisclosureInTx = Effect.fn(
  "SourceDisclosureStore.verifyCallerUserPrivateDisclosure",
)(function* (input: {
  readonly caller: Pick<ExecutionCallerContext, "bindingId" | "kind" | "botId">;
  readonly source: SourceRef;
  readonly ruleId?: ObservationRuleId;
  readonly disclosureId?: SourceDisclosureId;
}) {
  if (input.caller.kind === "room_member") {
    return false;
  }
  if (input.caller.kind === "ephemeral_worker") {
    const snapshot = yield* readWorkerPinnedDisclosuresInTx(input.caller.bindingId);
    if (
      snapshot === undefined ||
      snapshot.disclosures === undefined ||
      snapshot.disclosures.length === 0
    ) {
      return false;
    }
    const pinned = findMatchingPinnedDisclosure(snapshot.disclosures, input.source);
    if (pinned === undefined) return false;
    if (input.disclosureId !== undefined && input.disclosureId !== pinned.disclosureId) {
      return false;
    }
    const verified = yield* verifyLiveSourceDisclosureInTx({
      targetBotId: input.caller.botId,
      source: input.source,
      disclosureId: pinned.disclosureId,
      expectedRevision: pinned.revision,
      requirePinnedMatch: true,
      ...(input.ruleId === undefined ? {} : { ruleId: input.ruleId }),
    });
    return verified.decision === "allow";
  }
  const verified = yield* verifyLiveSourceDisclosureInTx({
    targetBotId: input.caller.botId,
    source: input.source,
    ...(input.ruleId === undefined ? {} : { ruleId: input.ruleId }),
    ...(input.disclosureId === undefined ? {} : { disclosureId: input.disclosureId }),
  });
  return verified.decision === "allow";
});

export const verifyWorkItemDisclosuresLiveInTx = Effect.fn(
  "SourceDisclosureStore.verifyWorkItemDisclosuresLive",
)(function* (workItemId: WorkItemId, targetBotId: BotId) {
  const sql = yield* SqlClient.SqlClient;
  const work = yield* readWorkItemInTx(workItemId);
  if (work === undefined || work.currentAttemptId === null) return true;
  const [attempt] = yield* sql<{ readonly executionSnapshotId: string | null }>`
    SELECT execution_snapshot_id AS executionSnapshotId
    FROM exodus_work_attempts WHERE attempt_id = ${work.currentAttemptId} LIMIT 1
  `;
  if (attempt?.executionSnapshotId == null) return true;
  const snapshot = yield* readExecutionSnapshot({
    snapshotId: attempt.executionSnapshotId as never,
  }).pipe(Effect.catchTags({ SchemaError: () => Effect.undefined }));
  const disclosures = snapshot?.disclosures;
  if (disclosures === undefined || disclosures.length === 0) return true;

  if (work.origin.audience.kind === "room" || work.origin.audience.kind === "project") {
    return false;
  }
  if (work.responsibleBotId !== targetBotId) {
    return false;
  }

  const now = yield* resolveNowIso();
  for (const pinned of disclosures) {
    const [row] = yield* sql<{ readonly active: number }>`
      SELECT 1 AS active FROM exodus_source_disclosure_grants
      WHERE disclosure_id = ${pinned.disclosureId}
        AND target_bot_id = ${targetBotId}
        AND revision = ${pinned.revision}
        AND revoked_at IS NULL
        AND (expires_at IS NULL OR expires_at > ${now})
      LIMIT 1
    `;
    if (row === undefined) return false;
  }
  return true;
});

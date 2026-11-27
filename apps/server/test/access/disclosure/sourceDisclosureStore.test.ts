import { expect, it } from "@effect/vitest";
import {
  ProjectId,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  Revision,
  SourceDisclosureId,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import {
  GrantSourceDisclosureCommand,
  RevokeSourceDisclosureCommand,
} from "@exodus/contracts/automation";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import {
  createRuleInTx,
  createSubscriptionInTx,
} from "../../../src/observation/truth/observationStore.ts";
import { createFormalSource } from "../../../src/source/reader/sourceStore.ts";
import {
  botId,
  insertSource,
  layer as authorizationLayer,
  mainCaller,
  otherBotId,
  roomCaller,
  seedMainBot,
  seedOtherBot,
  workerCaller,
} from "../session/Authorization.testkit.ts";
import {
  createSourceDisclosureInTx,
  dispatchDisclosureCommand,
  listActiveSourceDisclosuresInTx,
  revokeBotSourceDisclosuresInTx,
  verifyLiveSourceDisclosureInTx,
} from "../../../src/access/disclosure/sourceDisclosureStore.ts";

const now = "2026-11-26T00:00:00.000Z";
const future = "2026-12-01T00:00:00.000Z";
const expired = "2026-11-20T00:00:00.000Z";

const seedReceiptInTx = Effect.fn("DisclosureStoreTest.seedReceipt")(function* (
  requestId: RequestId,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_command_receipts (
      request_id, receipt_id, command, request_digest, payload_hash,
      outcome_json, attempt_id, native_commands_json, created_at
    ) VALUES (
      ${requestId}, ${`receipt:${requestId}`}, ${GrantSourceDisclosureCommand},
      ${`digest:${requestId}`}, ${`hash:${requestId}`},
      '{"kind":"success","value":{}}', NULL, '[]', ${now}
    )
  `;
});

it.effect(
  "grants, lists, verifies, and terminally revokes user_private disclosures with receipts",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(now));
      yield* seedMainBot();
      yield* seedOtherBot();
      const sql = yield* SqlClient.SqlClient;

      const privateSource = {
        sourceId: SourceId.make("src:user-private:note"),
        revision: Revision.make(1),
        owner: { kind: "user_private" as const },
        locator: {
          kind: "environment_event" as const,
          subscriptionId: "sub:user-private:inbox",
          eventId: "evt:priv:1",
        },
        digest: "digest-priv-1",
        author: { kind: "user" as const },
        publicationStatus: "committed" as const,
        createdAt: now,
      };
      yield* createFormalSource(privateSource);

      const sub = yield* createSubscriptionInTx({
        subscriptionId: ObservationSubscriptionId.make("sub:user-private:inbox"),
        sourceKind: "webhook",
        targetKey: "hook:private",
        credentialScopeKey: "user:priv",
        filterDigest: "all",
        ownerKind: "user_private",
        ownerId: "user",
        projectId: null,
        exclusiveBotId: null,
        schedule: null,
        nextDueAt: null,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });

      const disclosureId = SourceDisclosureId.make("disc:note:1");
      const receipt = yield* dispatchDisclosureCommand({
        command: GrantSourceDisclosureCommand,
        requestId: RequestId.make("req-grant-disc-1"),
        payload: {
          disclosureId,
          targetBotId: botId,
          sourceId: privateSource.sourceId,
          sourceRevision: privateSource.revision,
          expiresAt: future,
        },
      });
      expect(receipt.outcome.kind).toBe("success");

      const storedReceipt = yield* sql`
      SELECT command, request_id AS requestId FROM exodus_command_receipts
      WHERE request_id = 'req-grant-disc-1'
    `;
      expect(storedReceipt).toEqual([
        { command: GrantSourceDisclosureCommand, requestId: "req-grant-disc-1" },
      ]);

      const active = yield* listActiveSourceDisclosuresInTx({ targetBotId: botId, asOf: now });
      expect(active.map((d) => d.disclosureId)).toEqual([disclosureId]);

      const verified = yield* verifyLiveSourceDisclosureInTx({
        targetBotId: botId,
        source: { ...privateSource, deletedAt: null },
        now,
      });
      expect(verified).toMatchObject({ decision: "allow", disclosure: { disclosureId } });

      // Other bot receives no derived disclosure.
      expect(
        yield* verifyLiveSourceDisclosureInTx({
          targetBotId: otherBotId,
          source: { ...privateSource, deletedAt: null },
          now,
        }),
      ).toEqual({ decision: "deny", reason: "disclosure_missing" });

      // Revision mismatch does not leak under prior disclosure.
      expect(
        yield* verifyLiveSourceDisclosureInTx({
          targetBotId: botId,
          source: { ...privateSource, revision: Revision.make(2), deletedAt: null },
          now,
        }),
      ).toEqual({ decision: "deny", reason: "disclosure_missing" });

      // Expired timestamp denies access cleanly.
      expect(
        yield* verifyLiveSourceDisclosureInTx({
          targetBotId: botId,
          source: { ...privateSource, deletedAt: null },
          now: future,
        }),
      ).toEqual({ decision: "deny", reason: "disclosure_expired" });

      const staleRevoke = {
        command: RevokeSourceDisclosureCommand,
        requestId: RequestId.make("req-revoke-disc-stale"),
        expectedVersion: Revision.make(2),
        payload: { disclosureId },
      } as const;
      const rejected = yield* dispatchDisclosureCommand(staleRevoke);
      expect(rejected.outcome).toEqual({
        kind: "error",
        error: { _tag: "version_conflict", expectedVersion: 2, actualVersion: 1 },
      });
      expect(yield* dispatchDisclosureCommand(staleRevoke)).toEqual(rejected);
      expect(
        yield* verifyLiveSourceDisclosureInTx({
          targetBotId: botId,
          source: { ...privateSource, deletedAt: null },
          now,
        }),
      ).toMatchObject({ decision: "allow" });

      // Terminal revocation denies immediately and emits observation event.
      const revokeReceipt = yield* dispatchDisclosureCommand({
        command: RevokeSourceDisclosureCommand,
        requestId: RequestId.make("req-revoke-disc-1"),
        expectedVersion: Revision.make(1),
        payload: { disclosureId },
      });
      expect(revokeReceipt.outcome.kind).toBe("success");
      expect(yield* listActiveSourceDisclosuresInTx({ targetBotId: botId, asOf: now })).toEqual([]);
      expect(
        yield* verifyLiveSourceDisclosureInTx({
          targetBotId: botId,
          source: { ...privateSource, deletedAt: null },
          now,
        }),
      ).toEqual({ decision: "deny", reason: "disclosure_revoked" });

      // Subscription-scoped disclosure works with optional ruleId matching and stops after expiration/bot revocation.
      const rule = yield* createRuleInTx({
        ruleId: ObservationRuleId.make("rule:priv:1"),
        subscriptionId: sub.subscriptionId,
        executorKind: "bot_worker",
        responsibleBotId: botId,
        targetProjectId: null,
        workflowName: null,
        creatorKind: "user",
        grantId: null,
        grantRevision: null,
        action: {
          schemaVersion: 1,
          executorKind: "bot_worker",
          subject: "Inspect private inbox",
          params: {},
          toolIds: [],
          audience: { kind: "restricted_work" },
        },
        pendingProposal: null,
        resumeAfterSequence: null,
        coalesceWindowMs: 0,
        offlineCatchupEnabled: false,
        maxWakesPerWindow: 1,
        quotaWindowMs: 60_000,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
      const subDiscId = SourceDisclosureId.make("disc:sub:1");
      const grantSub = yield* dispatchDisclosureCommand({
        command: GrantSourceDisclosureCommand,
        requestId: RequestId.make("req-grant-disc-sub"),
        payload: {
          disclosureId: subDiscId,
          targetBotId: botId,
          ruleId: rule.ruleId,
          subscriptionId: sub.subscriptionId,
          expiresAt: future,
        },
      });
      expect(grantSub.outcome.kind).toBe("success");

      // Unscoped caller without ruleId cannot consume rule-scoped subscription disclosure unless pinned.
      expect(
        yield* verifyLiveSourceDisclosureInTx({
          targetBotId: botId,
          source: { ...privateSource, deletedAt: null },
          now,
        }),
      ).toEqual({ decision: "deny", reason: "rule_scope_mismatch" });
      expect(
        yield* verifyLiveSourceDisclosureInTx({
          targetBotId: botId,
          source: { ...privateSource, deletedAt: null },
          ruleId: rule.ruleId,
          now,
        }),
      ).toMatchObject({ decision: "allow", disclosure: { disclosureId: subDiscId } });

      // Reject expired grants at creation.
      const expiredGrant = yield* dispatchDisclosureCommand({
        command: GrantSourceDisclosureCommand,
        requestId: RequestId.make("req-grant-expired"),
        payload: {
          targetBotId: botId,
          subscriptionId: sub.subscriptionId,
          expiresAt: expired,
        },
      });
      expect(expiredGrant.outcome.kind).toBe("error");

      // Non-private sources cannot receive a disclosure grant.
      const projSourceId = SourceId.make("src:project-only");
      yield* insertSource({
        sourceId: projSourceId,
        ownerKind: "project",
        ownerId: ProjectId.make("project:a"),
        nativeKind: "project_file",
        scopeId: ProjectId.make("project:a"),
        nativeId: "a.md",
      });
      const badOwner = yield* dispatchDisclosureCommand({
        command: GrantSourceDisclosureCommand,
        requestId: RequestId.make("req-grant-project-fail"),
        payload: {
          targetBotId: botId,
          sourceId: projSourceId,
          sourceRevision: Revision.make(1),
        },
      });
      expect(badOwner.outcome.kind).toBe("error");

      // Bulk revocation revokes remaining active disclosures for the Bot.
      const bulkReq = RequestId.make("req-bulk-revoke-bot");
      const bulkRevoked = yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* seedReceiptInTx(bulkReq);
          return yield* revokeBotSourceDisclosuresInTx(botId, bulkReq, now);
        }),
      );
      expect(bulkRevoked.map((d) => d.disclosureId)).toEqual([subDiscId]);
      expect(
        yield* verifyLiveSourceDisclosureInTx({
          targetBotId: botId,
          source: { ...privateSource, deletedAt: null },
          ruleId: rule.ruleId,
          now,
        }),
      ).toEqual({ decision: "deny", reason: "disclosure_revoked" });

      // Observation projection events recorded for disclosure create + revokes.
      const events = yield* sql<{ readonly cnt: number }>`
      SELECT COUNT(*) AS cnt FROM orchestration_events
      WHERE aggregate_kind = 'exodus_observation'
        AND json_extract(payload_json, '$.entity.entity') = 'disclosure_grant'
    `;
      expect(Number(events[0]?.cnt ?? 0)).toBe(4);
      void [mainCaller, roomCaller, workerCaller, createSourceDisclosureInTx];
    }).pipe(Effect.provide(authorizationLayer)),
);

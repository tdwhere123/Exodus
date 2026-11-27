import { assert, it } from "@effect/vitest";
import { CommandEnvelope } from "@exodus/contracts/protocol/command";
import { GrantBotProjectCommand } from "@exodus/contracts/access";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { OrchestrationEventStore } from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import {
  botId,
  grantProject,
  insertBot,
  layer,
  projectA,
  revokeProject,
  seedMainBot,
} from "../session/Authorization.testkit.ts";

const readGrant = Effect.fn("ProjectGrantsTest.readGrant")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    readonly status: string;
    readonly revision: number;
  }>`
    SELECT status, revision FROM exodus_bot_project_grants
    WHERE bot_id = ${botId} AND project_id = ${projectA}
  `;
  return row;
});

const readBinding = Effect.fn("ProjectGrantsTest.readBinding")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    readonly status: string;
    readonly invalidationReason: string | null;
    readonly version: number;
  }>`
    SELECT status, invalidation_reason AS invalidationReason, version
    FROM exodus_execution_bindings WHERE bot_id = ${botId} AND project_id = ${projectA}
  `;
  return row;
});

it.effect(
  "grants a project, revokes it with dependent bindings, and re-grants a new revision",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      const events = yield* OrchestrationEventStore;
      const granted = yield* grantProject("request:grant");
      assert.equal(granted.outcome.kind, "success");
      assert.deepEqual(yield* readGrant(), { status: "active", revision: 1 });
      assert.deepEqual(yield* readBinding(), {
        status: "valid",
        invalidationReason: null,
        version: 1,
      });

      const revoked = yield* revokeProject("request:revoke");
      assert.equal(revoked.outcome.kind, "success");
      assert.deepEqual(yield* readGrant(), { status: "revoked", revision: 2 });
      assert.deepEqual(yield* readBinding(), {
        status: "invalidated",
        invalidationReason: "grant_revoked",
        version: 2,
      });

      const restored = yield* grantProject("request:regrant", { expectedVersion: 2 });
      assert.equal(restored.outcome.kind, "success");
      assert.deepEqual(yield* readGrant(), { status: "active", revision: 3 });
      assert.deepEqual(yield* readBinding(), {
        status: "invalidated",
        invalidationReason: "grant_revoked",
        version: 2,
      });

      const page = yield* events.readExodusEventsPage({
        afterSequence: 0,
        throughSequence: yield* events.latestExodusSequence,
        limit: 20,
      });
      const entities = page.map(({ event }) =>
        event.change.kind === "upsert" ? event.change.entity.entity : event.change.key.entity,
      );
      assert.deepEqual(entities, ["grant", "grant", "binding", "grant"]);
    }).pipe(Effect.provide(layer)),
);

const decodeEnvelope = Schema.decodeUnknownSync(CommandEnvelope);

it.effect("rejects a model-claimed grant at decode and a grant against a deleted bot", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    assert.throws(() =>
      decodeEnvelope({
        requestId: "request:model",
        expectedVersion: null,
        command: GrantBotProjectCommand,
        payload: {
          botId,
          projectId: projectA,
          reason: "Spoofed model claim",
          actor: { kind: "model" },
        },
      }),
    );
    assert.equal(yield* readGrant(), undefined);

    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      UPDATE exodus_bots SET lifecycle = 'deleting', deletion_barrier_at = updated_at
      WHERE bot_id = ${botId}
    `;
    const blocked = yield* grantProject("request:deleted");
    assert.deepEqual(blocked.outcome, { kind: "error", error: { _tag: "target_invalidated" } });
  }).pipe(Effect.provide(layer)),
);

it.effect("conflicts on a stale grant revision and refuses a revoke of a missing grant", () =>
  Effect.gen(function* () {
    yield* insertBot(botId);
    const missing = yield* revokeProject("request:missing");
    assert.deepEqual(missing.outcome, { kind: "error", error: { _tag: "target_invalidated" } });

    yield* grantProject("request:first");
    const stale = yield* grantProject("request:stale", { expectedVersion: 9 });
    assert.equal(stale.outcome.kind, "error");
    if (stale.outcome.kind === "error") {
      assert.equal(stale.outcome.error._tag, "version_conflict");
    }
  }).pipe(Effect.provide(layer)),
);

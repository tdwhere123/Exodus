import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { SourceAuthorization } from "../../../src/access/disclosure/SourceAuthorization.ts";
import {
  hasActiveProjectGrantInTx,
  hasNoRevokedProjectGrantInTx,
  projectGrantAllows,
  projectGrantExists,
  projectGrantRevision,
  readActiveProjectIdsInTx,
  readGrantFactsInTx,
  readGrant,
} from "../../../src/access/project-grants/ProjectGrants.ts";
import {
  botId,
  grantProject,
  layer,
  mainCaller,
  otherBotId,
  insertBot,
  projectA,
  revokeProject,
  seedMainBot,
} from "../session/Authorization.testkit.ts";

const readActions = Effect.fn("ProjectGrantActionsTest.readActions")(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{
    botId: string;
    canRead: number;
    canWork: number;
    readRevision: number | null;
    pinnedWork: number;
    revoked: number;
  }>`
    SELECT bot.bot_id AS botId,
      ${projectGrantAllows(sql, sql`bot.bot_id`, sql`${projectA}`, "read")} AS canRead,
      ${projectGrantAllows(sql, sql`bot.bot_id`, sql`${projectA}`, "work")} AS canWork,
      ${projectGrantRevision(sql, sql`bot.bot_id`, sql`${projectA}`, "read")} AS readRevision,
      ${projectGrantAllows(sql, sql`bot.bot_id`, sql`${projectA}`, "work", sql`2`)} AS pinnedWork,
      ${projectGrantExists(sql, sql`bot.bot_id`, sql`${projectA}`, "revoked")} AS revoked
    FROM exodus_bots AS bot ORDER BY bot.bot_id
  `;
});

it.effect("keeps read, work, pinned revision and explicit revocation distinct for each Bot", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedMainBot();
    yield* insertBot(otherBotId);
    const missing = { canRead: 0, canWork: 0, readRevision: null, pinnedWork: 0, revoked: 0 };
    assert.deepEqual(yield* readActions(), [
      { botId, ...missing },
      { botId: otherBotId, ...missing },
    ]);
    assert.isUndefined(yield* readGrantFactsInTx(botId, projectA));
    assert.isTrue(yield* hasNoRevokedProjectGrantInTx(botId, projectA));

    yield* grantProject("request:actions-read");
    assert.isTrue(yield* hasActiveProjectGrantInTx(botId, projectA));
    assert.deepEqual(yield* readActiveProjectIdsInTx(sql, botId), [{ projectId: projectA }]);
    assert.deepEqual(yield* readActions(), [
      { botId, canRead: 1, canWork: 0, readRevision: 1, pinnedWork: 0, revoked: 0 },
      { botId: otherBotId, ...missing },
    ]);

    yield* grantProject("request:actions-work", { access: "work", expectedVersion: 1 });
    assert.deepEqual((yield* readActions())[0], {
      botId,
      canRead: 1,
      canWork: 1,
      readRevision: 2,
      pinnedWork: 1,
      revoked: 0,
    });
    yield* grantProject("request:actions-downgrade", { access: "read", expectedVersion: 2 });
    assert.deepEqual((yield* readActions())[0], {
      botId,
      canRead: 1,
      canWork: 0,
      readRevision: 3,
      pinnedWork: 0,
      revoked: 0,
    });
    yield* revokeProject("request:actions-revoke", { expectedVersion: 3 });
    assert.isFalse(yield* hasActiveProjectGrantInTx(botId, projectA));
    assert.isFalse(yield* hasNoRevokedProjectGrantInTx(botId, projectA));
    assert.deepEqual(yield* readActiveProjectIdsInTx(sql, botId), []);
    assert.deepEqual((yield* readActions())[0], { botId, ...missing, revoked: 1 });

    yield* grantProject("request:actions-regrant", { access: "work", expectedVersion: 4 });
    assert.deepEqual((yield* readActions())[0], {
      botId,
      canRead: 1,
      canWork: 1,
      readRevision: 5,
      pinnedWork: 0,
      revoked: 0,
    });
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "reads grant changes inside the caller transaction and rolls back state and guarded writes together",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedMainBot();
      yield* grantProject("request:actions-transaction", { access: "work" });
      // Exercise the same INSERT ... SELECT fragment used by commit guards.
      yield* sql`CREATE TEMP TABLE authorized_writes (action TEXT NOT NULL)`;
      const write = sql`INSERT INTO authorized_writes (action)
      SELECT 'work' FROM exodus_bots AS bot WHERE bot.bot_id = ${botId}
        AND ${projectGrantAllows(sql, sql`bot.bot_id`, sql`${projectA}`, "work")}`;
      yield* write;
      const result = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`UPDATE exodus_bot_project_grants SET access = 'read', revision = 2
        WHERE bot_id = ${botId} AND project_id = ${projectA}`;
            assert.deepEqual((yield* readActions())[0], {
              botId,
              canRead: 1,
              canWork: 0,
              readRevision: 2,
              pinnedWork: 0,
              revoked: 0,
            });
            yield* write;
            assert.deepEqual(yield* sql`SELECT action FROM authorized_writes`, [
              { action: "work" },
            ]);
            yield* sql`UPDATE exodus_bot_project_grants SET access = 'work', revision = 3
        WHERE bot_id = ${botId} AND project_id = ${projectA}`;
            yield* write;
            assert.equal((yield* sql`SELECT action FROM authorized_writes`).length, 2);
            return yield* Effect.fail("rollback");
          }),
        )
        .pipe(Effect.flip);
      assert.equal(result, "rollback");
      assert.equal((yield* readActions())[0]?.canWork, 1);
      assert.deepEqual(yield* readGrantFactsInTx(botId, projectA), {
        status: "active",
        revision: 1,
      });
      assert.deepEqual(yield* sql`SELECT action FROM authorized_writes`, [{ action: "work" }]);
    }).pipe(Effect.provide(layer)),
);

it.effect("retains durable grant facts while a deleting Bot is denied live project access", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const auth = yield* SourceAuthorization;
    yield* seedMainBot();
    yield* grantProject("request:actions-deleting", { access: "work" });
    assert.equal((yield* auth.checkProjectAccessReadOnly(mainCaller, projectA)).decision, "allow");
    yield* sql`UPDATE exodus_bots SET lifecycle = 'deleting', deletion_barrier_at = updated_at
      WHERE bot_id = ${botId}`;
    assert.equal((yield* auth.checkProjectAccessReadOnly(mainCaller, projectA)).decision, "deny");
    const active = yield* readGrant(botId, projectA);
    assert.equal(active?.status, "active");
    assert.equal(active?.access, "work");
    assert.equal(active?.revision, 1);
    yield* sql`UPDATE exodus_bot_project_grants SET status = 'revoked', revision = 2
      WHERE bot_id = ${botId} AND project_id = ${projectA}`;
    const revoked = yield* readGrant(botId, projectA);
    assert.equal(revoked?.status, "revoked");
    assert.equal(revoked?.access, "work");
    assert.equal(revoked?.revision, 2);
    assert.isFalse(yield* hasActiveProjectGrantInTx(botId, projectA));
  }).pipe(Effect.provide(layer)),
);

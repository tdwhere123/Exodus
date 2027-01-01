import { expect, it } from "@effect/vitest";
import { AuthDefaultPairingScopes } from "@exodus/contracts/access";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as AuthPairingLinks from "../../../../src/access/session/store/AuthPairingLinks.ts";
import { pairingCredentialDigest } from "../../../../src/access/session/crypto/pairingCredentialDigest.ts";
import { runMigrations } from "../../../../src/composition/startup/migrations/Migrations.ts";

it.effect("migrates canonical pairing codes without reviving revoked, spent or expired links", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 26 });
    const createdAt = "2026-12-31T00:00:00.000Z";
    const future = "2027-01-01T00:00:00.000Z";
    const testAt = DateTime.makeUnsafe("2026-12-31T12:00:00.000Z");
    const fixtures = [
      {
        id: "active",
        credential: "FIXTUREACTIVE",
        expiresAt: future,
        consumedAt: null,
        revokedAt: null,
      },
      {
        id: "revoked",
        credential: "FIXTUREREVOKED",
        expiresAt: future,
        consumedAt: null,
        revokedAt: createdAt,
      },
      {
        id: "spent",
        credential: "FIXTURESPENT",
        expiresAt: future,
        consumedAt: createdAt,
        revokedAt: null,
      },
      {
        id: "expired",
        credential: "FIXTUREEXPIRED",
        expiresAt: createdAt,
        consumedAt: null,
        revokedAt: null,
      },
    ];
    for (const f of fixtures) {
      yield* sql`INSERT INTO auth_pairing_links(id,credential,method,scopes,subject,label,created_at,expires_at,consumed_at,revoked_at)
        VALUES(${f.id},${f.credential},'one-time-token',${JSON.stringify(AuthDefaultPairingScopes)},'one-time-token','fixture',${createdAt},${f.expiresAt},${f.consumedAt},${f.revokedAt})`;
    }
    const before = yield* sql<
      Record<string, unknown> & { credential: string }
    >`SELECT * FROM auth_pairing_links ORDER BY id`;
    expect(yield* runMigrations()).toEqual([
      [27, "PairingCredentialDigest"],
      [28, "PersonalReadFolders"],
      [29, "ReviewedWorkflowRemoteScope"],
      [30, "FileTaskReviews"],
    ]);
    const after = yield* sql`SELECT * FROM auth_pairing_links ORDER BY id`;
    expect(after).toEqual(
      before.map(({ credential, ...fields }) => ({
        ...fields,
        credential_digest: pairingCredentialDigest(credential),
      })),
    );
    expect(yield* runMigrations()).toEqual([]);
    expect(yield* sql`SELECT * FROM auth_pairing_links ORDER BY id`).toEqual(after);
    const repo = yield* AuthPairingLinks.AuthPairingLinkRepository;
    const consume = (credential: string) =>
      repo.consumeAvailable({
        credential,
        proofKeyThumbprint: null,
        now: testAt,
        consumedAt: testAt,
      });
    expect(Option.isSome(yield* consume("FIXTUREACTIVE"))).toBe(true);
    expect(Option.isNone(yield* consume("FIXTUREACTIVE"))).toBe(true);
    for (const f of fixtures.slice(1))
      expect(Option.isNone(yield* consume(f.credential))).toBe(true);
  }).pipe(
    Effect.provide(
      AuthPairingLinks.layer.pipe(
        Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
      ),
    ),
  ),
);

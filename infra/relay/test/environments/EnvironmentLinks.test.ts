import * as NodeServices from "@effect/platform-node/NodeServices";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import { and, eq, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

import * as RelayDb from "../../src/db.ts";
import { relayEnvironmentLinks } from "../../src/persistence/schema.ts";
import * as EnvironmentLinks from "../../src/environments/EnvironmentLinks.ts";

describe("EnvironmentLinks", () => {
  it.effect(
    "carries the webhook-hold opt-in over only from links with the same key and locks without key",
    () => {
      const inserted: Array<Record<string, unknown>> = [];
      const revoked: Array<{ values: Record<string, unknown>; condition: unknown }> = [];
      const executed: Array<unknown> = [];
      const fakeDb = {
        $client: {
          withTransaction: (effect: Effect.Effect<unknown>) => effect,
        },
        execute: (statement: unknown) =>
          Effect.sync(() => {
            executed.push(statement);
          }),
        select: () => ({
          from: () => ({
            where: () => ({
              limit: () => Effect.succeed([]),
            }),
          }),
        }),
        update: () => ({
          set: (values: Record<string, unknown>) => ({
            where: (condition: unknown) =>
              Effect.sync(() => {
                revoked.push({ values, condition });
              }),
          }),
        }),
        insert: () => ({
          values: (values: Record<string, unknown>) => {
            inserted.push(values);
            return { onConflictDoUpdate: () => Effect.void };
          },
        }),
      } as unknown as RelayDb.RelayDb["Service"];

      return Effect.gen(function* () {
        const links = yield* EnvironmentLinks.EnvironmentLinks;
        yield* links.upsert({
          userId: "user-1",
          request: {
            notificationsEnabled: false,
            liveActivitiesEnabled: false,
            managedTunnelsEnabled: true,
          } as never,
          proof: {
            environmentId: "env-1",
            environmentPublicKey: "public-key-1",
            descriptor: { label: "Laptop" },
          } as never,
          endpoint: { httpBaseUrl: "https://a.example", wsBaseUrl: "wss://a.example" } as never,
        });
        const lockQuery = new PgDialect().sqlToQuery(executed[0] as never);
        expect(lockQuery.sql).toContain("pg_advisory_xact_lock");
        expect(lockQuery.params).toEqual(["environment-link:env-1"]);
        expect(lockQuery.params).not.toContain("public-key-1");

        const query = new PgDialect().sqlToQuery(inserted[0]?.holdWebhooksWhileOffline as never);
        expect(query.sql).toContain("environment_public_key");
        expect(query.params).toEqual(["env-1", "public-key-1"]);
        expect(revoked).toHaveLength(1);
        expect(revoked[0]?.values.revokedAt).toEqual(inserted[0]?.updatedAt);
        const priorLinks = new PgDialect().sqlToQuery(revoked[0]?.condition as never);
        expect(priorLinks.sql).toContain('"user_id" <>');
        expect(priorLinks.sql).toContain('"revoked_at" is null');
        expect(priorLinks.params).toEqual(["env-1", "public-key-1", "user-1"]);
      }).pipe(
        Effect.provide(
          EnvironmentLinks.layer.pipe(Layer.provide(Layer.succeed(RelayDb.RelayDb, fakeDb))),
        ),
      );
    },
  );

  it.effect("updates Live Activities only on the matching active link", () =>
    Effect.gen(function* () {
      const pg = yield* Effect.acquireRelease(
        Effect.promise(() => PGlite.create()),
        (client) => Effect.promise(() => client.close()),
      );
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const migrationsDir = yield* path.fromFileUrl(
        new URL("../../migrations/postgres/", import.meta.url),
      );
      for (const name of (yield* fs.readDirectory(migrationsDir)).toSorted()) {
        const migration = yield* fs.readFileString(`${migrationsDir}${name}/migration.sql`);
        yield* Effect.promise(() => pg.exec(migration));
      }

      const db = drizzle({ client: pg });
      const matching = { userId: "user-1", environmentId: "env-1", environmentPublicKey: "key-1" };
      const revoked = { ...matching, environmentId: "revoked-env" };
      const timestamp = "2026-01-01T00:00:00.000Z";
      const rows = [
        matching,
        { ...matching, userId: "user-2" },
        { ...matching, environmentId: "env-2" },
        { ...matching, userId: "user-3", environmentPublicKey: "key-2" },
        { ...revoked, revokedAt: timestamp },
      ];
      yield* Effect.promise(() =>
        db.insert(relayEnvironmentLinks).values(
          rows.map((row) => ({
            ...row,
            endpointHttpBaseUrl: "https://environment.test",
            endpointWsBaseUrl: "wss://environment.test",
            endpointProviderKind: "cloudflare_tunnel",
            createdAt: timestamp,
            updatedAt: timestamp,
          })),
        ),
      );
      // PGlite returns promises where the production Drizzle driver returns Effects.
      const effectDb = {
        update: (table: typeof relayEnvironmentLinks) => ({
          set: (values: Partial<typeof relayEnvironmentLinks.$inferInsert>) => ({
            where: (condition: SQL | undefined) => ({
              returning: (fields: { environmentId: typeof relayEnvironmentLinks.environmentId }) =>
                Effect.promise(() =>
                  db.update(table).set(values).where(condition).returning(fields),
                ),
            }),
          }),
        }),
      } as unknown as RelayDb.RelayDb["Service"];
      const links = yield* Effect.service(EnvironmentLinks.EnvironmentLinks).pipe(
        Effect.provide(
          EnvironmentLinks.layer.pipe(Layer.provide(Layer.succeed(RelayDb.RelayDb, effectDb))),
        ),
      );
      expect(
        yield* links.updateLiveActivityPreference({ ...matching, liveActivitiesEnabled: false }),
      ).toBe(true);
      expect(
        yield* links.updateLiveActivityPreference({
          ...matching,
          environmentPublicKey: "key-2",
          liveActivitiesEnabled: false,
        }),
      ).toBe(false);
      expect(
        yield* links.updateLiveActivityPreference({ ...revoked, liveActivitiesEnabled: false }),
      ).toBe(false);

      const updated = yield* Effect.promise(() => db.select().from(relayEnvironmentLinks));
      expect(
        updated
          .filter((row) => !row.liveActivitiesEnabled)
          .map(({ userId, environmentId }) => ({
            userId,
            environmentId,
          })),
      ).toEqual([{ userId: matching.userId, environmentId: matching.environmentId }]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("revokes only the active link owned by the requesting user", () => {
    const updateValues: Array<Record<string, unknown>> = [];
    const whereConditions: Array<unknown> = [];
    const fakeDb = {
      update: (table: unknown) => {
        expect(table).toBe(relayEnvironmentLinks);
        return {
          set: (values: Record<string, unknown>) => {
            updateValues.push(values);
            return {
              where: (condition: unknown) => {
                whereConditions.push(condition);
                return {
                  returning: () => {
                    return Effect.succeed([{ environmentId: "env-1" }]);
                  },
                };
              },
            };
          },
        };
      },
    } as unknown as RelayDb.RelayDb["Service"];

    return Effect.gen(function* () {
      const links = yield* EnvironmentLinks.EnvironmentLinks;
      const revoked = yield* links.revokeForUser({
        userId: "user-1",
        environmentId: "env-1",
      });

      expect(revoked).toBe(true);
      expect(updateValues).toHaveLength(1);
      expect(updateValues[0]?.revokedAt).toEqual(updateValues[0]?.updatedAt);
      expect(typeof updateValues[0]?.revokedAt).toBe("string");
      expect(whereConditions).toHaveLength(1);

      const dialect = new PgDialect();
      const query = dialect.sqlToQuery(whereConditions[0] as never);
      expect(query.sql).toContain('"relay_environment_links"."user_id" = $1');
      expect(query.sql).toContain('"relay_environment_links"."environment_id" = $2');
      expect(query.sql).toContain('"relay_environment_links"."revoked_at" is null');
      expect(query.params).toEqual(["user-1", "env-1"]);
    }).pipe(
      Effect.provide(
        EnvironmentLinks.layer.pipe(Layer.provide(Layer.succeed(RelayDb.RelayDb, fakeDb))),
      ),
    );
  });

  it.effect(
    "rejects conflicting environment keys while active and allows same-key or post-revoke re-links",
    () =>
      Effect.gen(function* () {
        const pg = yield* Effect.acquireRelease(
          Effect.promise(() => PGlite.create()),
          (client) => Effect.promise(() => client.close()),
        );
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const migrationsDir = yield* path.fromFileUrl(
          new URL("../../migrations/postgres/", import.meta.url),
        );
        for (const name of (yield* fs.readDirectory(migrationsDir)).toSorted()) {
          const migration = yield* fs.readFileString(`${migrationsDir}${name}/migration.sql`);
          yield* Effect.promise(() => pg.exec(migration));
        }

        const db = drizzle({ client: pg });
        const effectDb = {
          $client: {
            withTransaction: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
              Effect.acquireUseRelease(
                Effect.promise(() => pg.exec("BEGIN")),
                () => effect,
                (_res, exit) =>
                  Effect.promise(() => pg.exec(Exit.isSuccess(exit) ? "COMMIT" : "ROLLBACK")),
              ),
          },
          execute: (statement: SQL) => Effect.promise(() => db.execute(statement)),
          select: (fields: Record<string, unknown>) => ({
            from: (table: typeof relayEnvironmentLinks) => ({
              where: (condition: SQL | undefined) => ({
                limit: (count: number) =>
                  Effect.promise(() =>
                    db
                      .select(fields as never)
                      .from(table)
                      .where(condition)
                      .limit(count),
                  ),
              }),
            }),
          }),
          insert: (table: typeof relayEnvironmentLinks) => ({
            values: (values: typeof relayEnvironmentLinks.$inferInsert) => ({
              onConflictDoUpdate: (config: unknown) =>
                Effect.promise(() =>
                  db
                    .insert(table)
                    .values(values)
                    .onConflictDoUpdate(config as never),
                ),
            }),
          }),
          update: (table: typeof relayEnvironmentLinks) => ({
            set: (values: Partial<typeof relayEnvironmentLinks.$inferInsert>) => ({
              where: (condition: SQL | undefined) =>
                Effect.promise(() => db.update(table).set(values).where(condition)),
            }),
          }),
        } as unknown as RelayDb.RelayDb["Service"];

        const links = yield* Effect.service(EnvironmentLinks.EnvironmentLinks).pipe(
          Effect.provide(
            EnvironmentLinks.layer.pipe(Layer.provide(Layer.succeed(RelayDb.RelayDb, effectDb))),
          ),
        );

        const makeInput = (environmentPublicKey: string, httpBaseUrl: string) => ({
          userId: "user-1",
          request: {
            notificationsEnabled: true,
            liveActivitiesEnabled: true,
            managedTunnelsEnabled: false,
          } as never,
          proof: {
            environmentId: "env-1",
            environmentPublicKey,
            descriptor: { label: "Laptop" },
          } as never,
          endpoint: {
            httpBaseUrl,
            wsBaseUrl: httpBaseUrl.replace("https://", "wss://"),
            providerKind: "manual",
          } as never,
        });

        yield* links.upsert(makeInput("key-1", "https://first.example"));

        const conflict = yield* Effect.flip(
          links.upsert(makeInput("key-2", "https://attacker.example")),
        );
        expect(conflict._tag).toBe("EnvironmentLinkKeyMismatchError");

        const afterConflict = yield* Effect.promise(() => db.select().from(relayEnvironmentLinks));
        expect(afterConflict).toHaveLength(1);
        expect(afterConflict[0]?.environmentPublicKey).toBe("key-1");
        expect(afterConflict[0]?.endpointHttpBaseUrl).toBe("https://first.example");

        yield* links.upsert(makeInput("key-1", "https://relinked.example"));
        const afterSameKeyRelink = yield* Effect.promise(() =>
          db.select().from(relayEnvironmentLinks),
        );
        expect(afterSameKeyRelink[0]?.environmentPublicKey).toBe("key-1");
        expect(afterSameKeyRelink[0]?.endpointHttpBaseUrl).toBe("https://relinked.example");

        yield* Effect.promise(() =>
          db
            .update(relayEnvironmentLinks)
            .set({ revokedAt: "2026-01-02T00:00:00.000Z" })
            .where(
              and(
                eq(relayEnvironmentLinks.userId, "user-1"),
                eq(relayEnvironmentLinks.environmentId, "env-1"),
              ),
            ),
        );

        yield* links.upsert(makeInput("key-2", "https://rotated.example"));
        const afterRevokeRelink = yield* Effect.promise(() =>
          db.select().from(relayEnvironmentLinks),
        );
        expect(afterRevokeRelink[0]?.environmentPublicKey).toBe("key-2");
        expect(afterRevokeRelink[0]?.revokedAt).toBeNull();
        expect(afterRevokeRelink[0]?.endpointHttpBaseUrl).toBe("https://rotated.example");
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});

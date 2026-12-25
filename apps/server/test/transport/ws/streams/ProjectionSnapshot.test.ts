import { assert, expect, it } from "@effect/vitest";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import { ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import { ProviderRegistry } from "../../../../src/execution/provider/registry/ProviderRegistry.ts";
import { makeProjectionSubscription } from "../../../../src/transport/ws/streams/ProjectionStream.ts";
import { admissionLayer } from "../../../execution/binding/Admission.testkit.ts";
import { layerReaderDatabase } from "../../../testkit/sqlite/SqliteRouting.ts";

const database = admissionLayer.pipe(Layer.provideMerge(layerReaderDatabase));
const now = "2026-11-26T00:00:00.000Z";

it.effect(
  "uses one provider baseline and delivers a change during the initial read at the same cursor",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
      INSERT INTO exodus_bots (bot_id, name, identity_color, lifecycle, version, created_at, updated_at,
        default_provider_instance_id, default_model)
      VALUES ('bot:race', 'Race', 'blue', 'active', 1, ${now}, ${now}, 'pi', 'anthropic/claude-sonnet')
    `;
      const ready: ServerProvider = {
        instanceId: ProviderInstanceId.make("pi"),
        driver: PI_DRIVER_KIND,
        enabled: true,
        installed: true,
        version: "1.6.0",
        status: "ready",
        auth: { status: "authenticated", type: "pi" },
        checkedAt: now,
        models: [
          { slug: "anthropic/claude-sonnet", name: "Fixture", isCustom: false, capabilities: null },
        ],
        slashCommands: [],
        skills: [],
      };
      const changes = yield* PubSub.unbounded<ReadonlyArray<ServerProvider>>();
      let reads = 0;
      const registry = Layer.mock(ProviderRegistry)({
        streamChanges: Stream.fromPubSub(changes),
        getProviders: Effect.gen(function* () {
          if (++reads > 1) return [ready];
          yield* PubSub.publish(changes, [ready]);
          return [];
        }),
      });
      const subscribe = yield* makeProjectionSubscription();
      const [first, sync, delta] = yield* subscribe({ after: null }).pipe(
        Stream.take(3),
        Stream.runCollect,
        Effect.provide(registry),
      );
      assert.equal(reads, 1);
      if (first?.kind !== "snapshot") return yield* Effect.die("Expected snapshot");
      expect(first.snapshot.botReadiness).toMatchObject([{ botId: "bot:race", status: "unready" }]);
      assert.deepStrictEqual(sync, { kind: "synchronized", cursor: first.snapshot.cursor });
      expect(delta).toMatchObject({
        kind: "delta",
        delta: {
          cursor: first.snapshot.cursor,
          event: {
            change: {
              kind: "upsert",
              entity: {
                entity: "bot_readiness",
                value: { botId: "bot:race", status: "ready" },
              },
            },
          },
        },
      });
    }).pipe(Effect.provide(database)),
);

it.live(
  "releases the WAL snapshot before a stalled first page and cancels the remaining pages",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
      WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM ids WHERE n < 513)
      INSERT INTO exodus_bots (bot_id, name, identity_color, lifecycle, version, created_at, updated_at)
      SELECT printf('bot:%03d', n), 'Fixture', 'blue', 'active', 1, ${now}, ${now} FROM ids
    `;
      const subscribe = yield* makeProjectionSubscription();
      const paused = yield* Deferred.make<void>();
      const closed = yield* Deferred.make<void>();
      const pages: number[] = [];
      const subscriber = yield* subscribe({ after: null }).pipe(
        Stream.runForEach((item) =>
          Effect.gen(function* () {
            if (item.kind !== "snapshot") return yield* Effect.die("Unexpected tail");
            pages.push(item.page);
            assert.isFalse(item.last);
            yield* Deferred.succeed(paused, undefined);
            return yield* Effect.never;
          }),
        ),
        Effect.provide(
          Layer.mock(ProviderRegistry)({
            getProviders: Effect.succeed([]),
            streamChanges: Stream.never.pipe(Stream.ensuring(Deferred.succeed(closed, undefined))),
          }),
        ),
        Effect.forkScoped,
      );
      yield* Deferred.await(paused);
      yield* sql`UPDATE exodus_bots SET name = 'After' WHERE bot_id = 'bot:001'`;
      const [wal] = yield* sql<{
        log: number;
        checkpointed: number;
      }>`PRAGMA wal_checkpoint(PASSIVE)`;
      assert.isAbove(wal!.log, 0);
      assert.equal(wal!.checkpointed, wal!.log);
      yield* Fiber.interrupt(subscriber);
      assert.isTrue(yield* Deferred.isDone(closed));
      assert.deepStrictEqual(pages, [0]);
    }).pipe(Effect.provide(database)),
);

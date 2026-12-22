import { Persistence } from "@exodus/client-runtime/host/connection";
import { EnvironmentQueryStore } from "@exodus/client-runtime/transport/rpc";
import { EnvironmentId, ThreadId } from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { TestClock } from "effect/testing";
import { vi } from "vite-plus/test";

import staleThreadFixture from "../../../../scripts/fixtures/issue-18188/seed-stale-thread-command.js?raw";
import * as ConnectionStorage from "~/connection/storage";

it.effect("seeds the stale command fixture in the application's current IndexedDB", () =>
  Effect.gen(function* () {
    const environmentId = EnvironmentId.make("stale-command-fixture");
    const threadId = ThreadId.make("fixture-thread");
    const itemId = "completed-command";
    const cache = yield* Persistence.EnvironmentCacheStore;
    const open = vi.spyOn(indexedDB, "open");
    expect(yield* cache.loadThread(environmentId, threadId)).toEqual(Option.none());
    const [databaseName] = open.mock.calls[0]!;
    const database = open.mock.results[0]!.value.result;
    const key = `${environmentId}:${threadId}`;
    yield* Effect.promise(
      () =>
        new Promise<void>((resolve, reject) => {
          const transaction = database.transaction("thread", "readwrite");
          transaction.objectStore("thread").put(
            JSON.stringify({
              snapshot: {
                projection: { turnItems: [], visibleTurnItems: [] },
                snapshotSequence: 1,
              },
            }),
            key,
          );
          transaction.oncomplete = () => resolve();
          transaction.onerror = () => reject(transaction.error);
        }),
    );

    const item = { id: itemId, type: "command_execution", status: "completed" };
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        projection: {
          turnItems: [item],
          visibleTurnItems: [{ sourceThreadId: threadId, item }],
        },
      }),
    );
    const globals = globalThis as typeof globalThis & {
      seedStaleThreadCommand?: (input: {
        environmentId: string;
        threadId: string;
        itemId: string;
      }) => Promise<unknown>;
    };
    const script = document.createElement("script");
    script.textContent = staleThreadFixture;
    document.head.append(script);
    try {
      const result = yield* Effect.promise(() =>
        globals.seedStaleThreadCommand!({ environmentId, threadId, itemId }),
      );
      expect(result).toMatchObject({ authoritativeStatus: "completed", omittedBeforeSeed: true });
      expect(open.mock.lastCall).toEqual([databaseName]);
    } finally {
      delete globals.seedStaleThreadCommand;
      script.remove();
      fetch.mockRestore();
      open.mockRestore();
    }
    yield* cache.clear(environmentId);
  }).pipe(Effect.provide(ConnectionStorage.layer)),
);

describe("IndexedDB query cache", () => {
  it.effect("round trips per environment and clears with the environment", () =>
    Effect.gen(function* () {
      const store = (yield* EnvironmentQueryStore)!;
      const first = EnvironmentId.make("query-first");
      yield* store.save(first, "pr", "cached");
      expect(yield* store.load(first, "pr")).toEqual(Option.some("cached"));
      expect(yield* store.load(EnvironmentId.make("query-second"), "pr")).toEqual(Option.none());
      yield* (yield* Persistence.EnvironmentCacheStore).clear(first);
      expect(yield* store.load(first, "pr")).toEqual(Option.none());
    }).pipe(Effect.provide(ConnectionStorage.layer)),
  );

  it.effect("two tabs' bursts of saves end within 256 rows and 32 MiB", () =>
    Effect.gen(function* () {
      const openTab = Layer.build(Layer.fresh(ConnectionStorage.layer)).pipe(
        Effect.map((context) => Context.get(context, EnvironmentQueryStore)!),
      );
      const tabs = [yield* openTab, yield* openTab];
      const environmentId = EnvironmentId.make("query-bounded");
      const saveAll = (keys: ReadonlyArray<string>, payload: (key: string) => string) =>
        Effect.forEach(keys, (key, index) =>
          tabs[index % 2]!.save(environmentId, key, payload(key)).pipe(
            Effect.andThen(TestClock.adjust("1 millis")),
          ),
        );
      const loadAll = (keys: ReadonlyArray<string>) =>
        Effect.forEach(keys, (key) => tabs[0]!.load(environmentId, key)).pipe(
          Effect.map((loaded) => loaded.filter(Option.isSome).map((stored) => stored.value)),
        );

      const rows = Array.from({ length: 300 }, (_, index) => `row-${index}`);
      yield* saveAll(rows, (key) => key);
      const keptRows = yield* loadAll(rows);
      expect(keptRows.length).toBeLessThanOrEqual(256);
      expect(keptRows).not.toContain("row-0");
      expect(keptRows).toContain("row-299");

      const answer = "x".repeat(4 * 1024 * 1024);
      const large = Array.from({ length: 9 }, (_, index) => `large-${index}`);
      yield* saveAll(large, () => answer);
      const keptBytes = (yield* loadAll([...rows, ...large])).reduce(
        (total, payload) => total + payload.length,
        0,
      );
      expect(keptBytes).toBeLessThanOrEqual(32 * 1024 * 1024);
      expect(yield* tabs[1]!.load(environmentId, "large-8")).toEqual(Option.some(answer));
    }),
  );

  it.effect("drops the older copy when an answer grows too large to keep", () =>
    Effect.gen(function* () {
      const store = (yield* EnvironmentQueryStore)!;
      const environmentId = EnvironmentId.make("query-oversize");
      yield* store.save(environmentId, "diff", "small");
      yield* store.save(environmentId, "diff", "x".repeat(4 * 1024 * 1024 + 1));
      expect(yield* store.load(environmentId, "diff")).toEqual(Option.none());
    }).pipe(Effect.provide(ConnectionStorage.layer)),
  );
});

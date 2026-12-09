import type { ServerConfig, ServerConfigStreamEvent } from "@exodus/contracts/host";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  resolveOpenDiscoveryForConfig,
  withLateConfigDiscovery,
} from "../../../../src/transport/ws/session/environmentDiscovery.ts";

it.effect("resolveOpenDiscoveryForConfig degrades timed-out probes to empty defaults", () =>
  Effect.gen(function* () {
    const fiber = yield* resolveOpenDiscoveryForConfig({
      editors: Effect.succeed(["file-manager"]),
      fileManagerRevealKind: Effect.never,
      remoteOpenTargets: Effect.never,
      directEndpoints: Effect.never,
    }).pipe(Effect.forkScoped({ startImmediately: true }));

    yield* TestClock.adjust("6 seconds");
    const discovery = yield* Fiber.join(fiber);

    assert.deepEqual(discovery, {
      availableEditors: ["file-manager"],
      remoteOpenTargets: [],
      directEndpoints: [],
    });
  }),
);

it.effect("withLateConfigDiscovery skips redundant direct endpoints snapshots", () =>
  Effect.gen(function* () {
    const bound = [{ kind: "lan" as const, httpBaseUrl: "http://127.0.0.1:3773/" }];
    const events = yield* withLateConfigDiscovery(
      {
        availableEditors: [],
        directEndpoints: bound,
        remoteOpenTargets: [],
        settings: {},
      } as unknown as ServerConfig,
      Stream.empty as Stream.Stream<ServerConfigStreamEvent>,
      {
        resolveAvailableEditors: () => Effect.succeed([]),
        resolveFileManagerRevealKind: () => Effect.undefined,
      },
      { resolveTargets: () => Effect.succeed([]) },
      { resolve: () => Effect.succeed(bound) },
    ).pipe(Stream.runCollect);

    assert.deepEqual(Array.from(events), []);
  }),
);

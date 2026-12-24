import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { AuthSessionState } from "@exodus/contracts/access";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../../../src/host/connection/model/model.ts";
import * as EnvironmentRegistry from "../../../src/host/connection/supervisor/registry.ts";
import * as EnvironmentSupervisor from "../../../src/host/connection/supervisor/supervisor.ts";
import * as RpcHttp from "../../../src/transport/rpc/http.ts";
import type { RpcSession } from "../../../src/transport/rpc/session.ts";
import {
  createEnvironmentSessionAtoms,
  sessionDeniesScope,
} from "../../../src/access/session/session.ts";
import {
  createEnvironmentQueryAtomFamily,
  createEnvironmentSubscriptionAtomFamily,
} from "../../../src/transport/rpc/runtime.ts";
import {
  EnvironmentQueryStore,
  QueryPersistenceSubject,
} from "../../../src/transport/rpc/queryPersistence.ts";
import { persistPullRequestStats } from "../../../src/workspace/source-control/pull-request/state/pullRequestStatsPersistence.ts";
import { ProjectId } from "@exodus/contracts/protocol/identity";

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});
const PREPARED: PreparedConnection = {
  environmentId: TARGET.environmentId,
  label: TARGET.label,
  httpBaseUrl: "https://environment.example.test",
  socketUrl: "wss://environment.example.test/ws",
  httpAuthorization: { _tag: "Bearer", token: "bearer-token" },
  target: TARGET,
};
const SESSION = {
  authenticated: true,
  auth: {
    policy: "remote-reachable",
    bootstrapMethods: [],
    sessionMethods: [],
    sessionCookieName: "t3_session",
  },
  scopes: ["orchestration:read"],
} satisfies AuthSessionState;

const rpcSession = (): RpcSession => ({ closed: Effect.never }) as unknown as RpcSession;

const makeHarness = Effect.fn("TestSessionState.makeHarness")(function* (
  reply: (requestNumber: number) => Promise<Response>,
) {
  let requestCount = 0;
  const transport = yield* SubscriptionRef.make(Option.some(rpcSession()));
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: TARGET,
    state: yield* SubscriptionRef.make<SupervisorConnectionState>({
      ...AVAILABLE_CONNECTION_STATE,
      phase: "connected",
    }),
    session: transport,
    prepared: yield* SubscriptionRef.make(Option.some(PREPARED)),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
  const followStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["followStream"] = (
    _environmentId,
    stream,
  ) => Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
  const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (_id, effect) =>
    Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
  const runtime = Atom.runtime(
    Layer.mergeAll(
      Layer.succeed(
        EnvironmentRegistry.EnvironmentRegistry,
        EnvironmentRegistry.EnvironmentRegistry.of({
          followStream,
          run,
        } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]),
      ),
      RpcHttp.layerRemoteHttpClient(async () => reply(++requestCount)),
      // The test's clock, so the retry wait moves with `TestClock.adjust`.
      Layer.succeed(Clock.Clock, yield* Clock.Clock),
    ),
  );
  const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (registry) =>
    Effect.sync(() => registry.dispose()),
  );
  const results = yield* Queue.unbounded<AsyncResult.AsyncResult<AuthSessionState, unknown>>();
  const atoms = createEnvironmentSessionAtoms(runtime);
  const atom = atoms.sessionStateAtom(TARGET.environmentId);
  const verified = atoms.verifiedSessionAtom(TARGET.environmentId);
  const unmount = registry.mount(verified);
  yield* Effect.addFinalizer(() => Effect.sync(unmount));
  const unsubscribe = registry.subscribe(atom, (result) => Queue.offerUnsafe(results, result), {
    immediate: true,
  });
  yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
  const nextSettled = Effect.fn("TestSessionState.nextSettled")(function* () {
    for (;;) {
      const result = yield* Queue.take(results);
      if (!result.waiting && result._tag !== "Initial") return result;
    }
  });
  return { runtime, registry, transport, nextSettled, verified: () => registry.get(verified) };
});

const unreachable = () => Promise.reject(new TypeError("Network request failed"));

describe("environment session state", () => {
  it.effect("partitions row-based persisted reads without changing their query key codec", () =>
    Effect.gen(function* () {
      const records = new Map<string, string>();
      const storage = {
        load: (_id: EnvironmentId, key: string) =>
          Effect.sync(() => Option.fromUndefinedOr(records.get(key))),
        save: (_id: EnvironmentId, key: string, value: string) =>
          Effect.sync(() => {
            records.set(key, value);
          }),
      };
      const cache = persistPullRequestStats();
      const ref = { projectId: ProjectId.make("project"), repository: "owner/repo", number: 1 };
      const stat = { ...ref, additions: 42, deletions: 3 };
      const key = JSON.stringify(["stats", { refs: [ref] }]);
      const asOwner = <A, E>(effect: Effect.Effect<A, E>, subject: string) =>
        effect.pipe(
          Effect.provideService(EnvironmentQueryStore, storage),
          Effect.provideService(QueryPersistenceSubject, subject),
        );
      yield* asOwner(cache.save(TARGET.environmentId, key, { stats: [stat] }), "first");
      expect(yield* asOwner(cache.load(TARGET.environmentId, key), "first")).toEqual(
        Option.some({ stats: [stat] }),
      );
      expect(yield* asOwner(cache.load(TARGET.environmentId, key), "second")).toEqual(
        Option.none(),
      );
      expect(
        yield* cache
          .load(TARGET.environmentId, key)
          .pipe(Effect.provideService(EnvironmentQueryStore, storage)),
      ).toEqual(Option.none());
      expect(records.size).toBe(1);
      expect(JSON.parse([...records.keys()][0]!)[0]).toBe("first");
    }),
  );
  it.effect(
    "keeps the last subject's queries and subscriptions on screen until a new subject is verified, and partitions persisted caches",
    () =>
      Effect.gen(function* () {
        const answer = Promise.withResolvers<Response>();
        const harness = yield* makeHarness((count) => {
          if (count === 1)
            return Promise.resolve(Response.json({ ...SESSION, localSubjectId: "first" }));
          if (count === 2) return answer.promise;
          return Promise.resolve(Response.json({ ...SESSION, authenticated: false }));
        });
        const loaded: string[] = [];
        let reads = 0;
        const query = createEnvironmentQueryAtomFamily(harness.runtime, {
          label: "subject-history",
          execute: () => Effect.sync(() => ++reads),
          persistence: {
            load: (_id, key) =>
              Effect.gen(function* () {
                loaded.push(JSON.stringify([yield* QueryPersistenceSubject, key]));
                return Option.none<number>();
              }),
            save: () => Effect.void,
          },
        })({ environmentId: TARGET.environmentId, input: {} });
        let subscriptions = 0;
        const subscription = createEnvironmentSubscriptionAtomFamily(harness.runtime, {
          label: "subject-projection",
          subscribe: () => Stream.succeed(++subscriptions),
        })({ environmentId: TARGET.environmentId, input: {} });
        harness.registry.mount(query);
        harness.registry.mount(subscription);
        yield* harness.nextSettled();
        yield* TestClock.adjust(1);
        expect(harness.registry.get(query)).toMatchObject({ _tag: "Success", value: 1 });
        expect(harness.registry.get(subscription)).toMatchObject({ _tag: "Success", value: 1 });
        yield* SubscriptionRef.set(harness.transport, Option.none());
        yield* TestClock.adjust(1);
        expect(harness.registry.get(query)).toMatchObject({ _tag: "Success", value: 1 });
        // E35: a dropped transport keeps the projection on screen instead of blanking it.
        expect(harness.registry.get(subscription)).toMatchObject({ _tag: "Success", value: 1 });
        yield* SubscriptionRef.set(harness.transport, Option.some(rpcSession()));
        yield* TestClock.adjust(1);
        expect(harness.registry.get(query)).toMatchObject({ _tag: "Success", value: 1 });
        expect(harness.registry.get(subscription)).toMatchObject({ _tag: "Success", value: 1 });
        expect(reads).toBe(1);
        answer.resolve(Response.json({ ...SESSION, localSubjectId: "second" }));
        yield* harness.nextSettled();
        yield* TestClock.adjust(1);
        expect(harness.registry.get(query)).toMatchObject({ _tag: "Success", value: 2 });
        expect(harness.registry.get(subscription)).toMatchObject({ _tag: "Success", value: 2 });
        expect([...new Set(loaded.map((key) => JSON.parse(key)[0]))]).toEqual(["first", "second"]);
        harness.registry.refresh(query);
        yield* TestClock.adjust(1);
        expect(harness.registry.get(query)).toMatchObject({ _tag: "Success", value: 3 });
        yield* SubscriptionRef.set(harness.transport, Option.some(rpcSession()));
        yield* harness.nextSettled();
        yield* TestClock.adjust(1);
        expect(harness.verified()).toBe("unauthenticated");
        expect(harness.registry.get(query)._tag).toBe("Initial");
        expect(harness.registry.get(subscription)._tag).toBe("Initial");
      }),
  );
  it.effect("hides the previous subject on disconnect, during reconnect and on revocation", () =>
    Effect.gen(function* () {
      const answer = Promise.withResolvers<Response>();
      const harness = yield* makeHarness((count) =>
        count === 1
          ? Promise.resolve(Response.json({ ...SESSION, localSubjectId: "owner" }))
          : answer.promise,
      );
      yield* harness.nextSettled();
      expect(harness.verified()).toMatchObject({ localSubjectId: "owner" });
      yield* SubscriptionRef.set(harness.transport, Option.none());
      yield* TestClock.adjust(1);
      expect(harness.verified()).toBeNull();
      yield* SubscriptionRef.set(harness.transport, Option.some(rpcSession()));
      yield* TestClock.adjust(1);
      expect(harness.verified()).toBeNull();
      answer.resolve(Response.json({ ...SESSION, authenticated: false }));
      yield* harness.nextSettled();
      expect(harness.verified()).toBe("unauthenticated");
    }),
  );
  it.effect("fetches permissions again when the connection is re-established", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness((requestNumber) =>
        requestNumber === 1 ? unreachable() : Promise.resolve(Response.json(SESSION)),
      );
      expect((yield* harness.nextSettled())._tag).toBe("Failure");

      yield* SubscriptionRef.set(harness.transport, Option.some(rpcSession()));

      expect(yield* harness.nextSettled()).toMatchObject({ _tag: "Success", value: SESSION });
    }),
  );

  it.effect("retries a failed permission check with backoff that restarts per connection", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness((requestNumber) =>
        requestNumber <= 3 ? unreachable() : Promise.resolve(Response.json(SESSION)),
      );
      expect((yield* harness.nextSettled())._tag).toBe("Failure");

      yield* TestClock.adjust("2 seconds");
      expect((yield* harness.nextSettled())._tag).toBe("Failure");

      yield* SubscriptionRef.set(harness.transport, Option.some(rpcSession()));
      expect((yield* harness.nextSettled())._tag).toBe("Failure");

      yield* TestClock.adjust("2 seconds");
      expect(yield* harness.nextSettled()).toMatchObject({ _tag: "Success", value: SESSION });
    }),
  );

  // "Cannot control" must reflect the host's answer, not a lookup still pending or lost on the network.
  it.effect("denies a scope only once the host has answered without it", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness((requestNumber) => {
        if (requestNumber === 1) return Promise.resolve(Response.json(SESSION));
        if (requestNumber === 2) return unreachable();
        return Promise.resolve(new Response(null, { status: 401 }));
      });
      expect(sessionDeniesScope(AsyncResult.initial(), "orchestration:read")).toBe(false);

      const answered = yield* harness.nextSettled();
      expect(sessionDeniesScope(answered, "orchestration:read")).toBe(false);
      expect(sessionDeniesScope(answered, "orchestration:operate")).toBe(true);

      yield* SubscriptionRef.set(harness.transport, Option.some(rpcSession()));
      const networkFailure = yield* harness.nextSettled();
      expect(networkFailure._tag).toBe("Failure");
      expect(sessionDeniesScope(networkFailure, "orchestration:operate")).toBe(false);

      yield* SubscriptionRef.set(harness.transport, Option.some(rpcSession()));
      expect(sessionDeniesScope(yield* harness.nextSettled(), "orchestration:read")).toBe(true);
    }),
  );
});

import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId, ProjectId } from "@exodus/contracts/protocol/identity";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ArchivedShellSnapshot,
} from "@exodus/contracts/execution";
import type { HttpClient } from "effect/http";
import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import {
  AVAILABLE_CONNECTION_STATE,
  ConnectionBlockedError,
  ConnectionTransientError,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../../../src/host/connection/model/model.ts";
import * as EnvironmentRegistry from "../../../src/host/connection/supervisor/registry.ts";
import * as EnvironmentSupervisor from "../../../src/host/connection/supervisor/supervisor.ts";
import type { WsRpcProtocolClient } from "../../../src/transport/rpc/protocol.ts";
import type * as RpcSession from "../../../src/transport/rpc/session.ts";
import type { QueryPersistence } from "../../../src/transport/rpc/queryPersistence.ts";
import {
  createEnvironmentQueryAtomFamily,
  selectEnvironmentQueryData,
  type QueryAnswerHandler,
} from "../../../src/transport/rpc/runtime.ts";

import { createOrchestrationEnvironmentAtoms } from "../../../src/legacy-ade/thread-controls/orchestration.ts";
import type { EnvironmentShellState } from "../../../src/execution/engine/shell/shell.ts";
import { v2Now, v2Project, v2ThreadId, v2ThreadShell } from "../../testkit/orchestrationV2TestFixtures.ts";

const QUERY_ENVIRONMENT = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("query-environment"),
  label: "Query environment",
  httpBaseUrl: "https://query.example.test",
  wsBaseUrl: "wss://query.example.test",
});

const decodeNumber = Schema.decodeUnknownEffect(Schema.Number);

const QUERY_RPC_SESSION = {} as RpcSession.RpcSession;

class TestQueryError extends Schema.TaggedError<TestQueryError>()("TestQueryError", {
  message: Schema.String,
}) {}

const OFFLINE_QUERY_FAILURE = new ConnectionTransientError({
  reason: "transport",
  detail: "Relay is unavailable.",
});

const BLOCKED_QUERY_FAILURE = new ConnectionBlockedError({
  reason: "permission",
  detail: "Access denied.",
});

function queryConnectionState(
  overrides: Partial<SupervisorConnectionState> = {},
): SupervisorConnectionState {
  return {
    ...AVAILABLE_CONNECTION_STATE,
    desired: true,
    network: "online",
    phase: "connected",
    attempt: 1,
    generation: 1,
    ...overrides,
  };
}

const makeEnvironmentQueryHarness = Effect.fn("TestEnvironmentQuery.makeHarness")(function* <A, E>(
  execute: Effect.Effect<A, E>,
  {
    refreshTrigger,
    idleTtlMs,
    persistence,
    initialState,
    rpcSession,
    isFinal,
    onAnswer,
  }: {
    readonly refreshTrigger?: Atom.Atom<unknown>;
    readonly onAnswer?: QueryAnswerHandler<undefined, A>;
    readonly isFinal?: (value: A) => boolean;
    readonly idleTtlMs?: number;
    readonly persistence?: QueryPersistence<A>;
    readonly initialState?: SupervisorConnectionState;
    readonly rpcSession?: RpcSession.RpcSession;
  } = {},
) {
  const supervisorState = yield* SubscriptionRef.make(initialState ?? queryConnectionState());
  const supervisorSession = yield* SubscriptionRef.make(
    Option.some(rpcSession ?? QUERY_RPC_SESSION),
  );
  const streamGeneration = yield* SubscriptionRef.make(0);
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: QUERY_ENVIRONMENT,
    state: supervisorState,
    session: supervisorSession,
    prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(Option.none()),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
  const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (_environmentId, effect) =>
    Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
  const followStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["followStream"] = (
    _environmentId,
    stream,
  ) =>
    SubscriptionRef.changes(streamGeneration).pipe(
      Stream.switchMap(() =>
        Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      ),
    );
  const environmentRegistry = EnvironmentRegistry.EnvironmentRegistry.of({
    run,
    followStream,
    stateChanges: () => SubscriptionRef.changes(supervisorState),
  } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
  const runtime = Atom.runtime(
    Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
  );
  const family = createEnvironmentQueryAtomFamily(runtime, {
    label: "test.environment-query",
    staleTimeMs: 60_000,
    ...(persistence === undefined ? {} : { persistence }),
    execute: () => execute,
    ...(refreshTrigger === undefined ? {} : { refreshTrigger: () => refreshTrigger }),
    ...(idleTtlMs === undefined ? {} : { idleTtlMs }),
    ...(isFinal === undefined ? {} : { isFinal }),
    ...(onAnswer === undefined ? {} : { onAnswer }),
  });

  return {
    runtime,
    family,
    atom: family({ environmentId: QUERY_ENVIRONMENT.environmentId, input: undefined }),
    supervisorSession,
    supervisorState,
    streamGeneration,
  };
});

/**
 * `getResult` resumes from inside the query's listener, so it only unsubscribes
 * once the reader yields.
 */
const readEnvironmentQuery = <A, E>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<AsyncResult.AsyncResult<A, E>>,
) =>
  AtomRegistry.getResult(registry, atom, { suspendOnWaiting: true }).pipe(
    Effect.tap(() => Effect.yieldNow),
  );

const mountEnvironmentQuery = Effect.fn("TestEnvironmentQuery.mount")(function* <A>(
  atom: Atom.Atom<A>,
) {
  const registry = AtomRegistry.make();
  const unmount = registry.mount(atom);
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      unmount();
      registry.dispose();
    }),
  );
  return registry;
});

it.effect.each([true, false])("loads thread link metadata with server support %s", (supported) =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project");
    const tag = supported
      ? ORCHESTRATION_V2_WS_METHODS.getThreadLinkMetadata
      : ORCHESTRATION_V2_WS_METHODS.getThreadTitles;
    const harness = yield* makeEnvironmentQueryHarness(Effect.void, {
      rpcSession: {
        initialConfig: Effect.succeed({ threadLinkMetadata: supported }),
        client: {
          [tag]: () =>
            Effect.succeed(supported ? { fork: { title: "Fork", projectId } } : { fork: "Fork" }),
        },
      } as unknown as RpcSession.RpcSession,
    });
    const runtime = harness.runtime as unknown as Atom.AtomRuntime<
      EnvironmentRegistry.EnvironmentRegistry | HttpClient.HttpClient
    >;
    const atom = createOrchestrationEnvironmentAtoms(runtime).threadLinkMetadata({
      environmentId: QUERY_ENVIRONMENT.environmentId,
      input: { threadIds: [ThreadId.make("fork")] },
    });
    const registry = yield* mountEnvironmentQuery(atom);
    expect(yield* readEnvironmentQuery(registry, atom)).toEqual({
      fork: { title: "Fork", projectId: supported ? projectId : null },
    });
  }),
);

it.effect("re-checks thread titles when one of their threads leaves the shell", () =>
  Effect.gen(function* () {
    const requests = yield* Queue.unbounded<Deferred.Deferred<Record<string, string>>>();
    const harness = yield* makeEnvironmentQueryHarness(Effect.void, {
      rpcSession: {
        client: {
          [ORCHESTRATION_V2_WS_METHODS.getThreadTitles]: () =>
            Effect.gen(function* () {
              const answer = yield* Deferred.make<Record<string, string>>();
              yield* Queue.offer(requests, answer);
              return yield* Deferred.await(answer);
            }),
        },
      } as unknown as RpcSession.RpcSession,
    });
    const shellState = Atom.make<Pick<EnvironmentShellState, "removedAt">>({
      removedAt: new Map(),
    }).pipe(Atom.keepAlive);
    const removed = (entries: ReadonlyArray<readonly [string, number]>) => ({
      removedAt: new Map(entries.map(([id, sequence]) => [ThreadId.make(id), sequence])),
    });
    // Thread titles never use the HTTP client.
    const runtime = harness.runtime as unknown as Atom.AtomRuntime<
      EnvironmentRegistry.EnvironmentRegistry | HttpClient.HttpClient
    >;
    const atom = createOrchestrationEnvironmentAtoms(runtime, {
      shellState: () => shellState,
    }).threadTitles({
      environmentId: QUERY_ENVIRONMENT.environmentId,
      input: { threadIds: [ThreadId.make("fork")] },
    });
    const registry = yield* mountEnvironmentQuery(atom);
    const settled: Array<Record<string, string>> = [];
    const unsubscribe = registry.subscribe(atom, (result) => {
      if (AsyncResult.isSuccess(result) && !result.waiting) settled.push(result.value);
    });
    yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));

    yield* Deferred.succeed(yield* Queue.take(requests), { fork: "Fork" });
    expect(yield* readEnvironmentQuery(registry, atom)).toEqual({ fork: "Fork" });

    registry.set(shellState, removed([["other", 5]]));
    expect(registry.get(atom).waiting).toBe(false);

    // Archiving and then deleting the fork both remove it from the shell.
    registry.set(shellState, removed([["fork", 6]]));
    const beforeDelete = yield* Queue.take(requests);
    registry.set(shellState, removed([["fork", 7]]));
    const afterDelete = yield* Queue.take(requests);
    yield* Deferred.succeed(beforeDelete, { fork: "Fork" });
    yield* Deferred.succeed(afterDelete, {});
    expect(yield* readEnvironmentQuery(registry, atom)).toEqual({});
    expect(settled).toEqual([{ fork: "Fork" }, {}]);
  }),
);

it.effect("re-reads an open archive when a thread leaves the shell", () =>
  Effect.gen(function* () {
    const requests =
      yield* Queue.unbounded<Deferred.Deferred<OrchestrationV2ArchivedShellSnapshot>>();
    const harness = yield* makeEnvironmentQueryHarness(Effect.void, {
      rpcSession: {
        client: {
          [ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot]: () =>
            Effect.gen(function* () {
              const answer = yield* Deferred.make<OrchestrationV2ArchivedShellSnapshot>();
              yield* Queue.offer(requests, answer);
              return yield* Deferred.await(answer);
            }),
        },
      } as unknown as RpcSession.RpcSession,
    });
    const shellState = Atom.make<Pick<EnvironmentShellState, "removedAt">>({
      removedAt: new Map(),
    }).pipe(Atom.keepAlive);
    const runtime = harness.runtime as unknown as Atom.AtomRuntime<
      EnvironmentRegistry.EnvironmentRegistry | HttpClient.HttpClient
    >;
    const atom = createOrchestrationEnvironmentAtoms(runtime, {
      shellState: () => shellState,
    }).archivedShellSnapshot({ environmentId: QUERY_ENVIRONMENT.environmentId, input: {} });
    const page = (threads: OrchestrationV2ArchivedShellSnapshot["threads"]) => ({
      schemaVersion: 1,
      snapshotSequence: 1,
      projects: [v2Project],
      threads,
    });
    const registry = yield* mountEnvironmentQuery(atom);
    const archivedIds = Effect.map(readEnvironmentQuery(registry, atom), (snapshot) =>
      snapshot.threads.map((thread) => thread.id),
    );
    yield* Deferred.succeed(yield* Queue.take(requests), page([]));
    expect(yield* archivedIds).toEqual([]);

    // Another client archives the thread, then deletes it from the archive.
    registry.set(shellState, { removedAt: new Map([[v2ThreadId, 2]]) });
    expect(registry.get(atom).waiting).toBe(true);
    yield* Deferred.succeed(
      yield* Queue.take(requests),
      page([{ ...v2ThreadShell, archivedAt: v2Now }]),
    );
    expect(yield* archivedIds).toEqual([v2ThreadId]);
    registry.set(shellState, { removedAt: new Map([[v2ThreadId, 3]]) });
    yield* Deferred.succeed(yield* Queue.take(requests), page([]));
    expect(yield* archivedIds).toEqual([]);
  }),
);

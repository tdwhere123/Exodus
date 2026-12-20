import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import { assert, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { ProviderSetupError } from "@exodus/contracts/execution";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import type { ProviderAuthController } from "../../../../src/execution/provider/credentials/ProviderAuthService.ts";
import type { AgentRuntimeDriver } from "@exodus/provider-core/server/AgentRuntimeProtocol";
import type { ProviderInstance } from "@exodus/provider-core/server/driver";
import * as ModelManifest from "../../../../src/execution/provider/catalog/ModelManifest.ts";
import * as ProviderInstanceRegistry from "../../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import * as ProviderAdapterRegistry from "../../../../src/execution/engine/sessions/ProviderAdapterRegistry.ts";
import { ProviderAdapterOpenSessionError } from "../../../../src/execution/engine/policy/runtime/providerRuntimeErrors.ts";

const driver = ProviderDriverKind.make("pi");
const personalId = ProviderInstanceId.make("pi_personal");
const workId = ProviderInstanceId.make("pi_work");

const makeRuntimeDriver = (
  instanceId: ProviderInstanceId,
  openSession: AgentRuntimeDriver["openSession"] = () =>
    Effect.die("sessions are not used by this registry test"),
): AgentRuntimeDriver => ({
  driverKind: driver,
  instanceId,
  openSession,
  listCatalog: () => Effect.die("catalog is not used by this registry test"),
  completeText: () => Effect.die("text generation is not used by this registry test"),
});

const makeInstance = (
  instanceId: ProviderInstanceId,
  runtimeDriver: AgentRuntimeDriver,
  version: string | null = null,
  refreshedVersion = version,
): ProviderInstance => ({
  instanceId,
  driverKind: driver,
  continuationIdentity: {
    driverKind: driver,
    continuationKey: `pi:test:${instanceId}`,
  },
  displayName: String(instanceId),
  enabled: true,
  snapshot: {
    getSnapshot: Effect.succeed({ version }),
    refresh: Effect.succeed({ version: refreshedVersion }),
  } as unknown as ProviderInstance["snapshot"],
  runtimeDriver,
  textGeneration: {} as ProviderInstance["textGeneration"],
});

const personalDriver = makeRuntimeDriver(personalId);
const workDriver = makeRuntimeDriver(workId);
const instances = [
  makeInstance(personalId, personalDriver),
  makeInstance(workId, workDriver),
] as const;
const layerInstanceRegistry = Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
  getInstance: (instanceId) =>
    Effect.succeed(instances.find((instance) => instance.instanceId === instanceId)),
  listInstances: Effect.succeed(instances),
  listUnavailable: Effect.succeed([]),
  streamChanges: Stream.empty,
  subscribeChanges: Effect.never,
});
const layerRegistry = ProviderAdapterRegistry.layerFromProviderInstanceRegistry.pipe(
  Layer.provide(ModelManifest.layerTest),
);
const layerTest = layerRegistry.pipe(Layer.provide(layerInstanceRegistry));

it.effect("routes two configured instances of the same driver independently", () =>
  Effect.gen(function* () {
    const registry = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;

    assert.strictEqual((yield* registry.get(personalId)).instanceId, personalId);
    assert.strictEqual((yield* registry.get(workId)).instanceId, workId);
    assert.deepEqual(yield* registry.list(), [personalId, workId]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each([false, true])(
  "returns runtime and continuation identity from one instance lookup when enabled is %s",
  (enabled) => {
    let lookups = 0;
    const instance = {
      ...makeInstance(personalId, personalDriver),
      enabled,
      continuationIdentity: { driverKind: driver, continuationKey: "pi:account:shared" },
    };
    return Effect.gen(function* () {
      const registry = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
      const entry = yield* registry.get(personalId);
      assert.equal(entry.enabled, enabled);
      assert.equal(entry.continuationKey, "pi:account:shared");
      assert.strictEqual(entry.runtimeDriver, personalDriver);
      assert.equal(lookups, 1);
    }).pipe(
      Effect.provide(layerRegistry),
      Effect.provideService(ProviderInstanceRegistry.ProviderInstanceRegistry, {
        getInstance: () =>
          Effect.sync(() => {
            lookups += 1;
            return instance;
          }),
        listInstances: Effect.succeed([instance]),
        listUnavailable: Effect.succeed([]),
        streamChanges: Stream.empty,
        subscribeChanges: Effect.never,
      }),
    );
  },
);

const openOn = Effect.fn("openOn")(function* (instance: ProviderInstance) {
  const registry = yield* Effect.service(ProviderAdapterRegistry.ProviderAdapterRegistryV2).pipe(
    Effect.provide(
      layerRegistry.pipe(
        Layer.provide(
          Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
            getInstance: () => Effect.succeed(instance),
          }),
        ),
      ),
    ),
  );
  return yield* (yield* registry.get(instance.instanceId))
    .openSession(
      {
        threadId: ThreadId.make("gated-thread"),
        providerSessionId: ProviderSessionId.make("gated-session"),
        modelSelection: { instanceId: instance.instanceId, model: "test-model" },
        runtimePolicy: {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: "/workspace",
        },
      },
      yield* Effect.provide(IdAllocator.IdAllocatorV2, IdAllocator.layer),
    )
    .pipe(Effect.exit);
});

it.effect("refuses a session only when a fresh probe still rates the version broken", () =>
  Effect.gen(function* () {
    const opened = makeRuntimeDriver(personalId, () =>
      Effect.succeed({
        sessionId: ProviderSessionId.make("gated-session"),
        nativeSessionId: Effect.succeed(null),
        events: Stream.empty,
        startTurn: () => Effect.die("unused"),
        steer: () => Effect.die("unused"),
        abort: () => Effect.die("unused"),
        respondToInteraction: () => Effect.die("unused"),
        compact: () => Effect.die("unused"),
        forkSession: () => Effect.die("unused"),
        readTranscript: () => Effect.die("unused"),
        setModel: () => Effect.die("unused"),
      }),
    );
    const refused = yield* openOn(makeInstance(personalId, opened, "0.50.0"));
    assert.include(JSON.stringify(refused), "0.50.0 does not work with this Exodus release");
    // Updated since the last probe.
    assert.isTrue(
      Exit.isSuccess(yield* openOn(makeInstance(personalId, opened, "0.50.0", "1.6.0"))),
    );
  }),
);

it.effect(
  "blocks a new session while another instance changes their shared provider credentials",
  () =>
    Effect.gen(function* () {
      const unused = () => Effect.die("unused auth operation");
      const auth: ProviderAuthController = {
        credentialBinding: { owner: "provider", key: "shared-cli" },
        isChangingCredentials: Effect.succeed(false),
        start: unused,
        complete: unused,
        cancel: unused,
        logout: unused,
        subscribe: () => Stream.empty,
      };
      const related = [
        { ...instances[0], auth },
        { ...instances[1], auth: { ...auth, isChangingCredentials: Effect.succeed(true) } },
      ];
      const registry = yield* Effect.service(
        ProviderAdapterRegistry.ProviderAdapterRegistryV2,
      ).pipe(
        Effect.provide(
          layerRegistry.pipe(
            Layer.provide(
              Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
                getInstance: (id) =>
                  Effect.succeed(related.find((instance) => instance.instanceId === id)),
                listInstances: Effect.succeed(related),
              }),
            ),
          ),
        ),
      );
      const adapter = yield* registry.get(personalId);
      const error = yield* adapter
        .openSession(
          {
            threadId: ThreadId.make("new-thread"),
            providerSessionId: ProviderSessionId.make("new-session"),
            modelSelection: { instanceId: personalId, model: "test-model" },
            runtimePolicy: {
              runtimeMode: "full-access",
              interactionMode: "default",
              cwd: "/workspace",
            },
          },
          yield* Effect.provide(IdAllocator.IdAllocatorV2, IdAllocator.layer),
        )
        .pipe(Effect.flip);
      assert.instanceOf(error, ProviderAdapterOpenSessionError);
      assert.instanceOf(error.cause, ProviderSetupError);
    }),
);

const makeSharedAuthController = (
  instanceId: ProviderInstanceId,
  credentialBinding: NonNullable<ProviderAuthController["credentialBinding"]>,
): ProviderAuthController => {
  const sessions = new Set<Scope.Closeable>();
  const unused = () => Effect.die("unused auth operation");
  const stopOwnedSessions = Effect.suspend(() =>
    Effect.forEach(Array.from(sessions), (session) => Scope.close(session, Exit.void), {
      discard: true,
      concurrency: "unbounded",
    }),
  );
  return {
    credentialBinding,
    start: unused,
    complete: unused,
    cancel: unused,
    subscribe: () => Stream.empty,
    withAccess: (task) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const parent = yield* Scope.Scope;
          const child = yield* Scope.make();
          sessions.add(child);
          yield* Scope.addFinalizer(
            child,
            Effect.sync(() => {
              sessions.delete(child);
            }),
          );
          yield* Scope.addFinalizer(parent, Scope.close(child, Exit.void));
          const fiber = yield* restore(task).pipe(
            Effect.provideService(Scope.Scope, child),
            Effect.forkIn(child),
          );
          return yield* restore(Fiber.await(fiber)).pipe(
            Effect.flatten,
            Effect.onExit((result) =>
              Exit.isFailure(result) ? Scope.close(child, Exit.void) : Effect.void,
            ),
          );
        }),
      ),
    logout: (stopSessions) =>
      stopSessions.pipe(
        Effect.ensuring(stopOwnedSessions),
        Effect.as({
          instanceId,
          phase: "idle" as const,
          flowId: null,
          authorizationUrl: null,
          expiresAt: null,
          message: "Signed out.",
        }),
      ),
  };
};

it.effect("interrupts admitted session startup when a shared peer signs out", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const stopped = yield* Deferred.make<void>();
    const binding = { owner: "provider" as const, key: "shared-cli" };
    const auth = makeSharedAuthController(personalId, binding);
    const peerAuth = makeSharedAuthController(workId, binding);
    const blockingDriver = makeRuntimeDriver(workId, () =>
      Effect.gen(function* () {
        yield* Deferred.succeed(entered, undefined);
        return yield* Effect.never;
      }).pipe(Effect.ensuring(Deferred.succeed(stopped, undefined))),
    );
    const related = [
      { ...instances[0], auth },
      { ...instances[1], auth: peerAuth, runtimeDriver: blockingDriver },
    ];
    const registry = yield* Effect.service(ProviderAdapterRegistry.ProviderAdapterRegistryV2).pipe(
      Effect.provide(
        layerRegistry.pipe(
          Layer.provide(
            Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
              getInstance: (id) =>
                Effect.succeed(related.find((instance) => instance.instanceId === id)),
              listInstances: Effect.succeed(related),
            }),
          ),
        ),
      ),
    );
    const guarded = yield* registry.get(workId);
    const startup = yield* guarded
      .openSession(
        {
          threadId: ThreadId.make("shared-startup"),
          providerSessionId: ProviderSessionId.make("shared-session"),
          modelSelection: { instanceId: workId, model: "test-model" },
          runtimePolicy: {
            runtimeMode: "full-access",
            interactionMode: "default",
            cwd: "/workspace",
          },
        },
        yield* Effect.provide(IdAllocator.IdAllocatorV2, IdAllocator.layer),
      )
      .pipe(Effect.forkChild);
    yield* Deferred.await(entered);
    yield* auth.logout(Effect.void);
    yield* Deferred.await(stopped);
    assert.isTrue(Exit.isFailure(yield* Fiber.await(startup)));
  }),
);

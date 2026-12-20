import { assert, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2ThreadProjection } from "@exodus/contracts/execution";
import { PiProviderCapabilitiesV2 } from "../../../testkit/execution/testProviderCapabilities.ts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProviderAdapterRegistry from "../../../../src/execution/engine/sessions/ProviderAdapterRegistry.ts";
import * as TestProviderAdapterRegistry from "../../../testkit/provider/ProviderAdapterRegistry.testkit.ts";
import * as ProviderSwitch from "../../../../src/execution/engine/sessions/ProviderSwitchService.ts";
import type { ProviderRuntimeEntry } from "../../../../src/execution/engine/sessions/ProviderAdapterRegistry.ts";

const driver = ProviderDriverKind.make("pi");
const currentInstanceId = ProviderInstanceId.make("pi_primary");
const currentSessionId = ProviderSessionId.make("session_primary");
const now = DateTime.makeUnsafe("2026-06-20T00:00:00.000Z");
const capabilitiesWithoutModelSwitch = {
  ...PiProviderCapabilitiesV2,
  sessions: {
    ...PiProviderCapabilitiesV2.sessions,
    supportsModelSwitchInSession: false,
  },
};

const planNegotiatedModelSwitch: ProviderRuntimeEntry["planSelectionTransition"] = ({
  sessionCapabilities,
}) =>
  Effect.succeed(
    sessionCapabilities.sessions.supportsModelSwitchInSession
      ? { type: "apply_on_next_turn" }
      : { type: "reject", reason: "The session does not support model switching." },
  );

function projection(): OrchestrationV2ThreadProjection {
  return {
    thread: {
      id: ThreadId.make("thread_switch_service"),
      modelSelection: { instanceId: currentInstanceId, model: "pi-model-a" },
      runtimeMode: "full-access",
      interactionMode: "default",
      worktreePath: "/repo",
    },
    providerSessions: [
      {
        id: currentSessionId,
        providerInstanceId: currentInstanceId,
        status: "ready",
        cwd: "/repo",
        capabilities: capabilitiesWithoutModelSwitch,
        updatedAt: now,
      },
    ],
    providerThreads: [],
  } as unknown as OrchestrationV2ThreadProjection;
}

function deadSessionRecord(
  id: string,
  status: "stopped" | "error",
  updatedAt: DateTime.Utc = DateTime.add(now, { seconds: 1 }),
) {
  return {
    ...projection().providerSessions[0]!,
    id: ProviderSessionId.make(id),
    status,
    updatedAt,
  };
}

function layerTest(
  metadata: Readonly<Record<string, { continuationKey: string; enabled?: boolean }>>,
  planSelectionTransition: ProviderRuntimeEntry["planSelectionTransition"] = () =>
    Effect.succeed({ type: "restart_session" }),
) {
  const layerRegistry = TestProviderAdapterRegistry.layerFromAdapters(
    Object.entries(metadata).map(([id, value]): ProviderRuntimeEntry => ({
      instanceId: ProviderInstanceId.make(id),
      driver,
      continuationKey: value.continuationKey,
      enabled: value.enabled ?? true,
      getCapabilities: () => Effect.succeed(capabilitiesWithoutModelSwitch),
      planSelectionTransition,
      openSession: () => Effect.die("ProviderSwitchService tests do not open sessions."),
    })),
  );
  return ProviderSwitch.layer.pipe(Layer.provide(layerRegistry));
}

it.effect("releases the newest live session, not the newest record overall", () =>
  Effect.gen(function* () {
    const service = yield* ProviderSwitch.ProviderSwitchServiceV2;
    const thread = projection();
    const newerLiveSessionId = ProviderSessionId.make("session_newer_live");
    const result = yield* service.plan({
      projection: {
        ...thread,
        providerSessions: [
          ...thread.providerSessions,
          {
            ...thread.providerSessions[0]!,
            id: newerLiveSessionId,
            updatedAt: DateTime.add(now, { seconds: 1 }),
          },
          deadSessionRecord("dead_session", "stopped", DateTime.add(now, { seconds: 2 })),
        ],
      },
      targetModelSelection: { instanceId: currentInstanceId, model: "pi-model-b" },
    });
    assert.equal(result.transition.type, "restart_and_resume");
    assert.deepEqual(result.releaseProviderSessionIds, [newerLiveSessionId]);
  }).pipe(
    Effect.provide(layerTest({ [currentInstanceId]: { continuationKey: "pi:account:primary" } })),
  ),
);

it.effect("creates a fresh session with handoff when every recorded session is dead", () =>
  Effect.gen(function* () {
    const service = yield* ProviderSwitch.ProviderSwitchServiceV2;
    const thread = projection();
    const result = yield* service.plan({
      projection: {
        ...thread,
        providerSessions: [
          deadSessionRecord("dead_session_older", "stopped"),
          deadSessionRecord("dead_session_newer", "error", DateTime.add(now, { seconds: 2 })),
        ],
      },
      targetModelSelection: { instanceId: currentInstanceId, model: "pi-model-b" },
    });
    assert.equal(result.transition.type, "create_with_handoff");
    assert.deepEqual(result.releaseProviderSessionIds, []);
  }).pipe(
    Effect.provide(layerTest({ [currentInstanceId]: { continuationKey: "pi:account:primary" } })),
  ),
);

function deadNativeThreadProjection(
  status: "stopped" | "error",
  capabilities = capabilitiesWithoutModelSwitch,
): OrchestrationV2ThreadProjection {
  const thread = projection();
  return {
    ...thread,
    thread: {
      ...thread.thread,
      activeProviderThreadId: ProviderThreadId.make("provider-thread:native"),
    },
    providerSessions: [{ ...deadSessionRecord("dead_session", status), capabilities }],
    providerThreads: [
      {
        id: ProviderThreadId.make("provider-thread:native"),
        driver,
        providerInstanceId: currentInstanceId,
        providerSessionId: ProviderSessionId.make("dead_session"),
        appThreadId: thread.thread.id,
        ownerNodeId: null,
        nativeThreadRef: {
          driver,
          nativeId: "native-thread:abc",
          strength: "strong",
        },
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: null,
        lastRunOrdinal: null,
        handoffIds: [],
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
      },
    ],
  } as OrchestrationV2ThreadProjection;
}

it.effect("falls back to the native provider thread when every recorded session is dead", () =>
  Effect.gen(function* () {
    const service = yield* ProviderSwitch.ProviderSwitchServiceV2;
    const result = yield* service.plan({
      projection: deadNativeThreadProjection("stopped"),
      targetModelSelection: { instanceId: currentInstanceId, model: "pi-model-b" },
    });
    assert.equal(result.transition.type, "restart_and_resume");
    assert.deepEqual(result.releaseProviderSessionIds, []);
  }).pipe(
    Effect.provide(layerTest({ [currentInstanceId]: { continuationKey: "pi:account:primary" } })),
  ),
);

it.effect("hands off from a native provider thread after its session detaches", () =>
  Effect.gen(function* () {
    const service = yield* ProviderSwitch.ProviderSwitchServiceV2;
    const result = yield* service.plan({
      projection: { ...deadNativeThreadProjection("stopped"), providerSessions: [] },
      targetModelSelection: {
        instanceId: ProviderInstanceId.make("pi_other"),
        model: "pi-model-b",
      },
    });
    assert.equal(result.transition.type, "create_with_handoff");
    assert.deepEqual(result.releaseProviderSessionIds, []);
  }).pipe(
    Effect.provide(
      layerTest({
        [currentInstanceId]: { continuationKey: "pi:account:primary" },
        pi_other: { continuationKey: "pi:account:other" },
      }),
    ),
  ),
);

it.effect.each(["stopped", "error"] as const)(
  "applies a model change on next turn when a %s session negotiated model switching",
  (deadStatus) =>
    Effect.gen(function* () {
      const service = yield* ProviderSwitch.ProviderSwitchServiceV2;
      const result = yield* service.plan({
        projection: deadNativeThreadProjection(deadStatus, PiProviderCapabilitiesV2),
        targetModelSelection: { instanceId: currentInstanceId, model: "pi-model-b" },
      });
      assert.equal(result.transition.type, "switch_model_in_session");
      assert.deepEqual(result.releaseProviderSessionIds, []);
    }).pipe(
      Effect.provide(
        layerTest(
          { [currentInstanceId]: { continuationKey: "pi:account:primary" } },
          planNegotiatedModelSwitch,
        ),
      ),
    ),
);

it.effect("applies a model change on next turn after a settled thread's session detached", () =>
  Effect.gen(function* () {
    const service = yield* ProviderSwitch.ProviderSwitchServiceV2;
    const result = yield* service.plan({
      projection: { ...deadNativeThreadProjection("stopped"), providerSessions: [] },
      targetModelSelection: { instanceId: currentInstanceId, model: "pi-model-b" },
    });
    assert.equal(result.transition.type, "switch_model_in_session");
    assert.deepEqual(result.releaseProviderSessionIds, []);
  }).pipe(
    Effect.provide(
      layerTest({ [currentInstanceId]: { continuationKey: "pi:account:primary" } }, () =>
        Effect.die("There is no session record with a negotiated selection policy."),
      ),
    ),
  ),
);

it.effect("rejects a model change the dead record never negotiated support for", () =>
  Effect.gen(function* () {
    const service = yield* ProviderSwitch.ProviderSwitchServiceV2;
    const result = yield* service
      .plan({
        projection: deadNativeThreadProjection("stopped"),
        targetModelSelection: { instanceId: currentInstanceId, model: "pi-model-b" },
      })
      .pipe(Effect.flip);
    assert.instanceOf(result, ProviderSwitch.ProviderSwitchPlanError);
  }).pipe(
    Effect.provide(
      layerTest(
        { [currentInstanceId]: { continuationKey: "pi:account:primary" } },
        planNegotiatedModelSwitch,
      ),
    ),
  ),
);

it.effect("distinguishes compatible and incompatible instances of the same driver", () =>
  Effect.gen(function* () {
    const service = yield* ProviderSwitch.ProviderSwitchServiceV2;
    const compatibleId = ProviderInstanceId.make("pi_compatible");
    const incompatibleId = ProviderInstanceId.make("pi_incompatible");
    const compatible = yield* service.plan({
      projection: projection(),
      targetModelSelection: { instanceId: compatibleId, model: "pi-model-a" },
    });
    const incompatible = yield* service.plan({
      projection: projection(),
      targetModelSelection: { instanceId: incompatibleId, model: "pi-model-a" },
    });
    assert.equal(compatible.transition.type, "restart_and_resume");
    assert.equal(incompatible.transition.type, "create_with_handoff");
  }).pipe(
    Effect.provide(
      layerTest({
        [currentInstanceId]: { continuationKey: "pi:account:primary" },
        pi_compatible: { continuationKey: "pi:account:primary" },
        pi_incompatible: { continuationKey: "pi:account:other" },
      }),
    ),
  ),
);

it.effect(
  "applies a next-turn selection change when a shared session's cwd is another thread's",
  () =>
    Effect.gen(function* () {
      const service = yield* ProviderSwitch.ProviderSwitchServiceV2;
      const thread = projection();
      const result = yield* service.plan({
        projection: {
          ...thread,
          providerSessions: [{ ...thread.providerSessions[0]!, cwd: "/other-thread-worktree" }],
        },
        targetModelSelection: {
          instanceId: currentInstanceId,
          model: "pi-model-a",
          options: [{ id: "fastMode", value: true }],
        },
      });
      assert.equal(result.transition.type, "switch_model_in_session");
      assert.deepEqual(result.releaseProviderSessionIds, []);
    }).pipe(
      Effect.provide(
        layerTest({ [currentInstanceId]: { continuationKey: "pi:account:primary" } }, () =>
          Effect.succeed({ type: "apply_on_next_turn" }),
        ),
      ),
    ),
);

it.effect("rejects a disabled instance before planning a model change", () =>
  Effect.gen(function* () {
    const service = yield* ProviderSwitch.ProviderSwitchServiceV2;
    const error = yield* service
      .plan({
        projection: projection(),
        targetModelSelection: { instanceId: currentInstanceId, model: "pi-model-b" },
      })
      .pipe(Effect.flip);
    assert.instanceOf(error, ProviderSwitch.ProviderSwitchPlanError);
  }).pipe(
    Effect.provide(
      layerTest(
        { [currentInstanceId]: { continuationKey: "pi:account:primary", enabled: false } },
        () => Effect.die("A disabled target must not plan a selection change."),
      ),
    ),
  ),
);

it.effect.each([false, true])(
  "reads each registration once when instanceChanged is %s",
  (instanceChanged) => {
    const targetId = instanceChanged ? ProviderInstanceId.make("pi_other") : currentInstanceId;
    const lookups: ProviderInstanceId[] = [];
    const registry = ProviderAdapterRegistry.ProviderAdapterRegistryV2.of({
      get: (instanceId) =>
        Effect.sync((): ProviderRuntimeEntry => {
          assert.isFalse(lookups.includes(instanceId));
          lookups.push(instanceId);
          return {
            instanceId,
            driver,
            continuationKey: "pi:account:primary",
            enabled: true,
            getCapabilities: () => Effect.succeed(capabilitiesWithoutModelSwitch),
            planSelectionTransition: () => Effect.succeed({ type: "restart_session" }),
            openSession: () => Effect.die("This test only plans a switch."),
          };
        }),
      list: () => Effect.succeed([currentInstanceId, targetId]),
    });
    return Effect.gen(function* () {
      const service = yield* ProviderSwitch.ProviderSwitchServiceV2;
      const result = yield* service.plan({
        projection: projection(),
        targetModelSelection: { instanceId: targetId, model: "pi-model-b" },
      });
      assert.equal(result.transition.type, "restart_and_resume");
      assert.deepEqual(
        lookups,
        instanceChanged ? [currentInstanceId, targetId] : [currentInstanceId],
      );
    }).pipe(
      Effect.provide(ProviderSwitch.layer),
      Effect.provideService(ProviderAdapterRegistry.ProviderAdapterRegistryV2, registry),
    );
  },
);

it.effect("rejects an unregistered target instance", () =>
  Effect.gen(function* () {
    const service = yield* ProviderSwitch.ProviderSwitchServiceV2;
    const error = yield* service
      .plan({
        projection: projection(),
        targetModelSelection: {
          instanceId: ProviderInstanceId.make("missing"),
          model: "pi-model-b",
        },
      })
      .pipe(Effect.flip);
    assert.instanceOf(error, ProviderSwitch.ProviderSwitchPlanError);
  }).pipe(
    Effect.provide(layerTest({ [currentInstanceId]: { continuationKey: "pi:account:primary" } })),
  ),
);

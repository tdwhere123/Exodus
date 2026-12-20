import { ProviderDriverKind, ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import {
  ProviderSetupError,
  type OrchestrationV2ProviderCapabilities,
} from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import type { AgentRuntimeDriver } from "@exodus/provider-core/server/AgentRuntimeProtocol";
import type { ProviderInstance } from "@exodus/provider-core/server/driver";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

import * as ModelManifest from "../../provider/catalog/ModelManifest.ts";
import { brokenRuntimeError } from "../../provider/installation/providerCompatibility.ts";
import * as ProviderInstanceRegistry from "../../provider/registry/ProviderInstanceRegistry.ts";
import {
  PI_PROVIDER_CAPABILITIES,
  type ProviderSelectionTransitionInput,
  type ProviderSelectionTransitionPlan,
  turnScopedSelectionTransition,
} from "../../provider/piCapabilities.ts";
import {
  type ProviderAdapterV2Error,
  ProviderAdapterOpenSessionError,
} from "../policy/runtime/providerRuntimeErrors.ts";
import type {
  ProviderAdapterV2OpenSessionInput,
  ProviderAdapterV2SessionRuntime,
} from "../policy/runtime/providerRuntimeTypes.ts";
import { openAgentRuntimeSession } from "./bridge/openAgentRuntimeSession.ts";

const isProviderSetupError = Schema.is(ProviderSetupError);

export class ProviderAdapterRegistryLookupError extends Schema.TaggedError<ProviderAdapterRegistryLookupError>()(
  "ProviderAdapterRegistryLookupError",
  {
    instanceId: ProviderInstanceId,
  },
) {
  override get message(): string {
    return `No orchestration provider runtime is registered for ${this.instanceId}.`;
  }
}

export const ProviderAdapterRegistryV2Error = Schema.Union([ProviderAdapterRegistryLookupError]);
export type ProviderAdapterRegistryV2Error = typeof ProviderAdapterRegistryV2Error.Type;

export interface ProviderRuntimeEntry {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly continuationKey: string;
  readonly enabled: boolean;
  readonly runtimeDriver?: AgentRuntimeDriver | undefined;
  readonly capabilities?: OrchestrationV2ProviderCapabilities | undefined;
  readonly getCapabilities: () => Effect.Effect<
    OrchestrationV2ProviderCapabilities,
    ProviderAdapterV2Error
  >;
  readonly planSelectionTransition: (
    input: ProviderSelectionTransitionInput,
  ) => Effect.Effect<ProviderSelectionTransitionPlan, ProviderAdapterV2Error>;
  readonly openSession: (
    input: ProviderAdapterV2OpenSessionInput,
    idAllocator: IdAllocator.IdAllocatorV2["Service"],
  ) => Effect.Effect<ProviderAdapterV2SessionRuntime, ProviderAdapterV2Error, Scope.Scope>;
}

export interface ProviderAdapterRegistryV2Shape {
  readonly get: (
    instanceId: ProviderInstanceId,
  ) => Effect.Effect<ProviderRuntimeEntry, ProviderAdapterRegistryV2Error>;
  readonly list: () => Effect.Effect<ReadonlyArray<ProviderInstanceId>>;
}

export class ProviderAdapterRegistryV2 extends Context.Service<
  ProviderAdapterRegistryV2,
  ProviderAdapterRegistryV2Shape
>()("@exodus/server/execution/engine/sessions/ProviderAdapterRegistry/ProviderAdapterRegistryV2") {}

const refuseBrokenRuntime = (
  instance: ProviderInstance,
  manifest: ModelManifest.ModelManifest["Service"],
) =>
  Effect.fnUntraced(function* (snapshot: ServerProvider) {
    return snapshot.version
      ? brokenRuntimeError({
          instanceId: instance.instanceId,
          name: snapshot.displayName ?? instance.displayName ?? instance.driverKind,
          version: snapshot.version,
          advisory: ModelManifest.providerCompatibility(
            yield* manifest.current,
            instance.driverKind,
            snapshot.version,
          ),
        })
      : undefined;
  });

const openWithInstanceAuth = Effect.fnUntraced(function* (input: {
  readonly instance: ProviderInstance;
  readonly instances: ProviderInstanceRegistry.ProviderInstanceRegistry["Service"];
  readonly manifest: ModelManifest.ModelManifest["Service"];
  readonly openInput: ProviderAdapterV2OpenSessionInput;
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
}) {
  const { instance, instances, manifest, openInput } = input;
  const refuseBroken = refuseBrokenRuntime(instance, manifest);
  let refused = yield* refuseBroken(yield* instance.snapshot.getSnapshot);
  // The last probe may predate an update, so refresh once before refusing.
  if (refused) refused = yield* refuseBroken(yield* instance.snapshot.refresh);
  if (refused) return yield* refused;

  const openRaw = openAgentRuntimeSession({
    driver: instance.driverKind,
    instanceId: instance.instanceId,
    runtimeDriver: instance.runtimeDriver,
    openInput,
    idAllocator: input.idAllocator,
    capabilities: PI_PROVIDER_CAPABILITIES,
  });

  const auth = instance.auth;
  if (!auth) return yield* openRaw;

  const binding = auth.credentialBinding;
  const related = binding
    ? (yield* instances.listInstances).filter(
        (candidate) =>
          candidate.auth?.credentialBinding?.key === binding.key &&
          candidate.auth.credentialBinding.owner === binding.owner,
      )
    : [instance];
  for (const peer of related) {
    if (peer.auth?.isChangingCredentials && (yield* peer.auth.isChangingCredentials)) {
      return yield* new ProviderSetupError({
        instanceId: instance.instanceId,
        operation: "session",
        detail: "This provider's sign-in is changing. Try again after it finishes.",
      });
    }
  }
  let admitted: Effect.Effect<
    ProviderAdapterV2SessionRuntime,
    ProviderAdapterV2Error | ProviderSetupError,
    Scope.Scope
  > = openRaw;
  // Shared credential changes must interrupt a peer's startup too.
  for (const peer of related) {
    if (peer.auth?.withAccess) admitted = peer.auth.withAccess(admitted);
  }
  return yield* admitted;
});

function makeInstanceRuntimeEntry(
  instance: ProviderInstance,
  instances: ProviderInstanceRegistry.ProviderInstanceRegistry["Service"],
  manifest: ModelManifest.ModelManifest["Service"],
): ProviderRuntimeEntry {
  return {
    instanceId: instance.instanceId,
    driver: instance.driverKind,
    continuationKey: instance.continuationIdentity.continuationKey,
    enabled: instance.enabled,
    runtimeDriver: instance.runtimeDriver,
    capabilities: PI_PROVIDER_CAPABILITIES,
    getCapabilities: () => Effect.succeed(PI_PROVIDER_CAPABILITIES),
    planSelectionTransition: (input) => Effect.succeed(turnScopedSelectionTransition(input)),
    openSession: (openInput, idAllocator) =>
      openWithInstanceAuth({ instance, instances, manifest, openInput, idAllocator }).pipe(
        Effect.mapError((cause) =>
          isProviderSetupError(cause)
            ? new ProviderAdapterOpenSessionError({
                driver: instance.driverKind,
                providerSessionId: openInput.providerSessionId,
                cause,
              })
            : cause,
        ),
      ),
  };
}

export const layerFromProviderInstanceRegistry: Layer.Layer<
  ProviderAdapterRegistryV2,
  never,
  ProviderInstanceRegistry.ProviderInstanceRegistry | ModelManifest.ModelManifest
> = Layer.effect(
  ProviderAdapterRegistryV2,
  Effect.gen(function* () {
    const instances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    const manifest = yield* ModelManifest.ModelManifest;
    return ProviderAdapterRegistryV2.of({
      get: Effect.fn("ProviderAdapterRegistryV2.get")(function (instanceId) {
        return instances.getInstance(instanceId).pipe(
          Effect.flatMap((instance) => {
            if (instance === undefined) {
              return new ProviderAdapterRegistryLookupError({ instanceId });
            }
            return Effect.succeed(makeInstanceRuntimeEntry(instance, instances, manifest));
          }),
        );
      }),
      list: Effect.fn("ProviderAdapterRegistryV2.list")(function () {
        return instances.listInstances.pipe(
          Effect.map((available) => available.map((instance) => instance.instanceId)),
        );
      }),
    });
  }),
);

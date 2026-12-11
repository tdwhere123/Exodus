import type { ProviderUsageLimitsUpdate } from "@exodus/contracts/execution";
import { ServerSettingsError, type ServerProvider } from "@exodus/contracts/host";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ProviderHost from "../adapter/ProviderHost.ts";
import type { ProviderMaintenanceCapabilities } from "./snapshotProbe.ts";

export type ProviderUsageLimitsReport = ProviderUsageLimitsUpdate & {
  readonly checkedAt: string;
  readonly authLabel?: string;
  readonly complete?: boolean;
};

export interface ManagedServerProvider {
  readonly resolveMaintenance: (options?: {
    readonly fresh?: boolean;
  }) => Effect.Effect<ProviderMaintenanceCapabilities>;
  readonly getSnapshot: Effect.Effect<ServerProvider>;
  readonly isAwaitingFirstCheck?: Effect.Effect<boolean>;
  /** Observe the initial probe without starting or retrying it; also settles on failure or shutdown. */
  readonly awaitFirstCheck?: Effect.Effect<void>;
  readonly hydrateCachedStatus?: false;
  readonly refresh: Effect.Effect<ServerProvider>;
  readonly refreshUsage?: Effect.Effect<void, ServerSettingsError>;
  readonly streamChanges: Stream.Stream<ServerProvider>;
  readonly applyUsageLimits: (update: ProviderUsageLimitsReport) => Effect.Effect<void>;
}

/** Lightweight single-runtime snapshot holder backed by Host settings + explicit checks. */
export const makeManagedSnapshot = Effect.fn("snapshot.makeManagedSnapshot")(function* (input: {
  readonly resolveMaintenance: ManagedServerProvider["resolveMaintenance"];
  readonly initialSnapshot: Effect.Effect<ServerProvider>;
  readonly checkProvider: Effect.Effect<ServerProvider, ServerSettingsError>;
  readonly invalidateUsageCache?: Effect.Effect<void>;
  readonly hydrateCachedStatus?: false;
}): Effect.fn.Return<
  ManagedServerProvider,
  ServerSettingsError,
  Scope.Scope | ProviderHost.ProviderHost
> {
  const host = yield* ProviderHost.ProviderHost;
  const refreshSemaphore = yield* Semaphore.make(1);
  const pubsub = yield* Effect.acquireRelease(PubSub.unbounded<ServerProvider>(), PubSub.shutdown);
  const initial = yield* input.initialSnapshot;
  const stateRef = yield* Ref.make({ snapshot: initial, checked: false });
  const scope = yield* Effect.scope;
  const firstCheck = yield* Deferred.make<void>();

  const publish = (next: ServerProvider) =>
    Ref.modify(stateRef, (cur) => [
      !Equal.equals(cur.snapshot, next),
      { snapshot: next, checked: true },
    ]).pipe(Effect.flatMap((changed) => (changed ? PubSub.publish(pubsub, next) : Effect.void)));

  const refresh = refreshSemaphore.withPermits(1)(
    input.checkProvider.pipe(
      Effect.tap(publish),
      Effect.catch(() => Ref.get(stateRef).pipe(Effect.map((s) => s.snapshot))),
    ),
  );

  // Trigger initial probe once host startup readiness completes (or immediately when no gate is configured).
  yield* (host.awaitServerReady ?? Effect.void).pipe(
    Effect.andThen(refresh.pipe(Effect.ignore)),
    Effect.ensuring(Deferred.succeed(firstCheck, undefined)),
    Effect.forkIn(scope),
  );

  return {
    resolveMaintenance: input.resolveMaintenance,
    getSnapshot: Ref.get(stateRef).pipe(Effect.map((s) => s.snapshot)),
    isAwaitingFirstCheck: Ref.get(stateRef).pipe(Effect.map((s) => !s.checked)),
    awaitFirstCheck: Deferred.await(firstCheck),
    ...(input.hydrateCachedStatus === false ? { hydrateCachedStatus: false as const } : {}),
    refresh,
    streamChanges: Stream.fromPubSub(pubsub),
    applyUsageLimits: () => Effect.void,
  };
});

import { msg } from "gt-i18n";
import { translatableDetail } from "../../diagnostics/translatable.ts";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import {
  type ConnectionCatalogEntry,
  type ConnectionCredential,
  type ConnectionRoute,
  type PlatformConnectionRegistration,
  SshConnectionProfile,
  connectionRegistrationCatalogEntry,
} from "../model/catalog.ts";
import { ConnectionBlockedError } from "../model/model.ts";
import * as EnvironmentSupervisor from "./supervisor.ts";
import { pullRequestRoutingConnectionKey } from "../model/pullRequestRoutingPermissions.ts";
import {
  RELAY_ROUTE_ID,
  connectionRouteId,
  connectionRoutes,
  entryWithRoutes,
  hasSavedBearerRoute,
  mergeLearnedRoutes,
  routesAfterRemoving,
  type ReportedEndpoint,
} from "../model/routes.ts";
import {
  unsupportedState,
  PlatformEnvironmentRemovalError,
  isSshConnectionProfile,
  loadRegistry,
  createLeaseLock,
  createSupervisorScopes,
  EnvironmentRegistry,
  createRegistryCommands,
} from "./registryLifecycle.ts";

export {
  EnvironmentNotRegisteredError,
  PlatformEnvironmentRemovalError,
  EnvironmentRegistry,
} from "./registryLifecycle.ts";

function revokePlatformTrust(
  permissions: ReturnType<typeof createRegistryCommands>["pullRequestRoutingPermissions"],
  environmentId: EnvironmentId,
  message: string,
) {
  return permissions.forget(environmentId).pipe(
    Effect.tapError((error) => Effect.logWarning(message, { environmentId, error })),
    Effect.exit,
  );
}

function createPlatformInstaller(ctx: ReturnType<typeof createRegistryCommands>) {
  const installPlatformRegistration = Effect.fn("EnvironmentRegistry.installPlatformRegistration")(
    function* (registration: PlatformConnectionRegistration) {
      const registered = connectionRegistrationCatalogEntry(registration);
      const target = registered.target;
      return yield* ctx.withLeaseLock(
        target.environmentId,
        Effect.gen(function* () {
          let applied = true;
          const previous = (yield* SubscriptionRef.get(ctx.entries)).get(target.environmentId);
          const entry: ConnectionCatalogEntry =
            previous?.unsupportedReason !== undefined &&
            pullRequestRoutingConnectionKey(previous) ===
              pullRequestRoutingConnectionKey(registered)
              ? { ...registered, ...unsupportedState(previous) }
              : registered;
          const persisted = (yield* Ref.get(ctx.persistedEnvironmentIds)).has(target.environmentId);
          if (
            persisted ||
            (previous !== undefined &&
              pullRequestRoutingConnectionKey(previous) !== pullRequestRoutingConnectionKey(entry))
          ) {
            const revoked = yield* revokePlatformTrust(
              ctx.pullRequestRoutingPermissions,
              target.environmentId,
              "Could not clear pull request routing permission for a platform environment.",
            );
            if (Exit.isFailure(revoked)) return false;
          }
          yield* Ref.update(ctx.platformEnvironmentIds, (current) => {
            const next = new Set(current);
            next.add(target.environmentId);
            return next;
          });

          // Secondary desktop-local backends (e.g. a parallel WSL backend) live
          // on their own loopback origin, so they authenticate with a bearer
          // token instead of the primary's same-origin cookie. Stash it where
          // the resolver's bearer broker looks it up.
          let bearerChanged = false;
          if (registration._tag === "BearerConnectionRegistration") {
            const stored = yield* ctx.credentials
              .get(registration.target.connectionId)
              .pipe(Effect.orElseSucceed(() => Option.none<ConnectionCredential>()));
            bearerChanged =
              Option.isNone(stored) || !Equal.equals(stored.value, registration.credential);
          }

          if (persisted) {
            const removed = yield* ctx.registrations.remove(target.environmentId).pipe(
              Effect.tap(() =>
                Ref.update(ctx.persistedEnvironmentIds, (current) => {
                  const next = new Set(current);
                  next.delete(target.environmentId);
                  return next;
                }),
              ),
              Effect.as(true),
              Effect.catch((error) =>
                Effect.logWarning(
                  "Could not remove a persisted registration shadowed by a platform environment.",
                  {
                    environmentId: target.environmentId,
                    error,
                  },
                ).pipe(Effect.as(false)),
              ),
            );
            applied &&= removed;
          }

          let bearerReplaced = false;
          if (registration._tag === "BearerConnectionRegistration") {
            const written = yield* ctx.credentials
              .put(registration.target.connectionId, registration.credential)
              .pipe(
                Effect.as(true),
                Effect.catch((error) =>
                  Effect.logWarning("Could not store the platform bearer credential.", {
                    environmentId: target.environmentId,
                    error,
                  }).pipe(Effect.as(false)),
                ),
              );
            // Only a bearer that was actually stored can be retried with; a
            // failed write leaves the rejected one in place.
            bearerReplaced = written && bearerChanged;
            applied &&= written;
          }

          const priorScope = (yield* SubscriptionRef.get(ctx.serviceScopes)).get(
            target.environmentId,
          );
          yield* ctx.installEntryLocked(entry, { retainEquivalentRuntime: true });

          if (
            bearerReplaced &&
            registration._tag === "BearerConnectionRegistration" &&
            registration.credential._tag === "BearerConnectionCredential"
          ) {
            const scope = (yield* SubscriptionRef.get(ctx.serviceScopes)).get(target.environmentId);
            if (scope !== undefined && scope === priorScope) {
              yield* scope.supervisor.bearerStored(
                registration.target.connectionId,
                registration.credential.token,
              );
            }
          }
          return applied;
        }),
      );
    },
  );

  return { ...ctx, installPlatformRegistration };
}

// Keep setup in the parent span.
const createPlatformReconciliation = Effect.fnUntraced(function* (
  ctx: ReturnType<typeof createPlatformInstaller>,
) {
  const {
    cache,
    ownedDataCleanup,
    credentials,
    pullRequestRoutingPermissions,
    entries,
    platformEnvironmentIds,
    withLeaseLock,
    closeServiceScope,
    installPlatformRegistration,
  } = ctx;
  const removePlatformEnvironment = Effect.fn("EnvironmentRegistry.removePlatformEnvironment")(
    function* (environmentId: EnvironmentId) {
      return yield* withLeaseLock(
        environmentId,
        Effect.gen(function* () {
          const entry = (yield* SubscriptionRef.get(entries)).get(environmentId);
          const revoked = yield* revokePlatformTrust(
            pullRequestRoutingPermissions,
            environmentId,
            "Could not clear pull request routing permission after platform removal.",
          );
          if (Exit.isFailure(revoked)) return false;
          yield* Ref.update(platformEnvironmentIds, (current) => {
            const next = new Set(current);
            next.delete(environmentId);
            return next;
          });
          yield* closeServiceScope(environmentId);
          yield* SubscriptionRef.update(entries, (current) => {
            const next = new Map(current);
            next.delete(environmentId);
            return next;
          });
          if (entry !== undefined && entry.target._tag === "BearerConnectionTarget") {
            yield* credentials.remove(entry.target.connectionId).pipe(
              Effect.catch((error) =>
                Effect.logWarning("Could not clear the platform bearer credential.", {
                  environmentId,
                  error,
                }),
              ),
            );
          }
          yield* Effect.all(
            [
              cache.clear(environmentId).pipe(
                Effect.catch((error) =>
                  Effect.logWarning("Could not clear cached environment data after removal.", {
                    environmentId,
                    error,
                  }),
                ),
              ),
              ownedDataCleanup.clear(environmentId),
            ],
            { concurrency: "unbounded", discard: true },
          );
          return true;
        }),
      );
    },
  );

  /** Succeeds with `false` when a best-effort write failed, so an identical repeat retries it. */
  const applyPlatformRegistrations = Effect.fn("EnvironmentRegistry.reconcilePlatform")(function* (
    platformRegistrations: ReadonlyArray<PlatformConnectionRegistration>,
  ) {
    const desiredIds = new Set(
      platformRegistrations.map((registration) => registration.target.environmentId),
    );
    const currentPlatformIds = yield* Ref.get(platformEnvironmentIds);
    const removed = yield* Effect.forEach(currentPlatformIds, (environmentId) =>
      desiredIds.has(environmentId)
        ? Effect.succeed(true)
        : removePlatformEnvironment(environmentId),
    );
    const installed = yield* Effect.forEach(platformRegistrations, installPlatformRegistration);
    return [...removed, ...installed].every(Boolean);
  });

  const reconcileLock = yield* Semaphore.make(1);
  let appliedPlatformRegistrations: ReadonlyArray<PlatformConnectionRegistration> | undefined;
  // Untraced: platforms repeat unchanged registrations every few seconds, and a
  // span per poll would make idle clients export traces continuously.
  // applyPlatformRegistrations owns the reconciliation span.
  const reconcilePlatform = Effect.fnUntraced(function* (
    platformRegistrations: ReadonlyArray<PlatformConnectionRegistration>,
  ) {
    if (Equal.equals(appliedPlatformRegistrations, platformRegistrations)) return;
    appliedPlatformRegistrations = undefined;
    if (yield* applyPlatformRegistrations(platformRegistrations)) {
      appliedPlatformRegistrations = platformRegistrations;
    }
  }, reconcileLock.withPermits(1));

  /** Callers hold its lease lock. */

  return { ...ctx, reconcilePlatform };
});

function createRemoval(ctx: Effect.Success<ReturnType<typeof createPlatformReconciliation>>) {
  const {
    registrations,
    cache,
    ownedDataCleanup,
    pullRequestRoutingPermissions,
    ssh,
    entries,
    platformEnvironmentIds,
    persistedEnvironmentIds,
    withLeaseLock,
    getEntry,
    closeServiceScope,
  } = ctx;
  const disconnectSsh = (environmentId: EnvironmentId, profile: SshConnectionProfile) =>
    ssh.disconnect(profile.target).pipe(
      Effect.tapError((error) =>
        Effect.logWarning("Could not disconnect the managed SSH environment.", {
          environmentId,
          error,
        }),
      ),
      Effect.ignore,
    );

  const removeLocked = Effect.fn("EnvironmentRegistry.removeLocked")(function* (
    environmentId: EnvironmentId,
  ) {
    if ((yield* Ref.get(platformEnvironmentIds)).has(environmentId)) {
      return yield* new PlatformEnvironmentRemovalError({
        environmentId,
      });
    }
    const entry = yield* getEntry(environmentId);

    yield* pullRequestRoutingPermissions.forget(environmentId);
    yield* registrations.remove(environmentId);
    yield* Ref.update(persistedEnvironmentIds, (current) => {
      const next = new Set(current);
      next.delete(environmentId);
      return next;
    });
    yield* closeServiceScope(environmentId);
    yield* SubscriptionRef.update(entries, (current) => {
      const next = new Map(current);
      next.delete(environmentId);
      return next;
    });
    yield* Effect.all(
      [
        cache.clear(environmentId).pipe(
          Effect.catch((error) =>
            Effect.logWarning("Could not clear cached environment data after removal.", {
              environmentId,
              error,
            }),
          ),
        ),
        ownedDataCleanup.clear(environmentId),
      ],
      { concurrency: "unbounded", discard: true },
    );

    for (const route of connectionRoutes(entry)) {
      const profile = Option.getOrNull(route.profile);
      if (profile !== null && isSshConnectionProfile(profile)) {
        yield* disconnectSsh(environmentId, profile);
      }
    }
  });

  const remove = Effect.fn("EnvironmentRegistry.remove")(function* (environmentId: EnvironmentId) {
    return yield* withLeaseLock(environmentId, removeLocked(environmentId));
  });

  return { ...ctx, disconnectSsh, removeLocked, remove };
}

function createRouteLearning(ctx: ReturnType<typeof createRemoval>) {
  const {
    registrations,
    profiles,
    entries,
    serviceScopes,
    platformEnvironmentIds,
    withLeaseLock,
    persistedRoutes,
  } = ctx;
  // Plain HTTP routes are unusable from an HTTPS page, which blocks mixed content.
  const loc = (globalThis as { readonly location?: { readonly protocol?: string } }).location;
  const allowInsecureRoutes = loc?.protocol !== "https:";

  /**
   * Learned routes reuse the active route's credential, so they do not revoke pull request routing
   * trust the way a newly paired address does.
   */
  const learnRoutes = Effect.fn("EnvironmentRegistry.learnRoutes")(function* (input: {
    readonly environmentId: EnvironmentId;
    readonly activeRoute: ConnectionRoute;
    readonly reported: ReadonlyArray<ReportedEndpoint>;
  }) {
    return yield* withLeaseLock(
      input.environmentId,
      Effect.gen(function* () {
        if ((yield* Ref.get(platformEnvironmentIds)).has(input.environmentId)) {
          return Option.none<ConnectionCatalogEntry>();
        }
        const entry = (yield* SubscriptionRef.get(entries)).get(input.environmentId);
        if (entry === undefined) return Option.none<ConnectionCatalogEntry>();
        const routes = mergeLearnedRoutes({
          entry,
          activeRoute: input.activeRoute,
          reported: input.reported,
          allowInsecure: allowInsecureRoutes,
        });
        if (routes === null) return Option.none<ConnectionCatalogEntry>();
        const next = entryWithRoutes(entry, routes);
        const previousProfiles = new Map(
          connectionRoutes(entry).map((route) => [
            connectionRouteId(route.target),
            Option.getOrNull(route.profile),
          ]),
        );
        for (const route of routes) {
          const profile = Option.getOrNull(route.profile);
          if (
            profile === null ||
            previousProfiles.get(connectionRouteId(route.target)) === profile
          ) {
            continue;
          }
          yield* profiles.put(profile);
        }
        yield* registrations.setRoutes(input.environmentId, persistedRoutes(next));
        const lease = (yield* SubscriptionRef.get(serviceScopes)).get(input.environmentId);
        if (lease !== undefined) {
          yield* SubscriptionRef.update(serviceScopes, (current) =>
            new Map(current).set(input.environmentId, { ...lease, entry: next }),
          );
        }
        yield* SubscriptionRef.update(entries, (current) =>
          new Map(current).set(input.environmentId, next),
        );
        return Option.some(next);
      }),
    ).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not save routes learned from the environment.", {
          environmentId: input.environmentId,
          error,
        }).pipe(Effect.as(Option.none<ConnectionCatalogEntry>())),
      ),
    );
  });

  return { ...ctx, learnRoutes };
}

function createRouteCommands(ctx: ReturnType<typeof createRouteLearning>) {
  const {
    entries,
    withLeaseLock,
    acquireSupervisor,
    replaceRoutesLocked,
    userEntry,
    disconnectSsh,
    removeLocked,
  } = ctx;
  const removeRoute = Effect.fn("EnvironmentRegistry.removeRoute")(function* (
    environmentId: EnvironmentId,
    routeId: string,
  ) {
    // One lock for the whole decision: a route registered between "this was
    // the last route" and the removal must not be deleted with it.
    yield* withLeaseLock(
      environmentId,
      Effect.gen(function* () {
        const entry = yield* userEntry(environmentId);
        const routes = connectionRoutes(entry);
        const route = routes.find((candidate) => connectionRouteId(candidate.target) === routeId);
        if (route === undefined) return;
        const remaining = routesAfterRemoving(routes, routeId);
        if (remaining.length === 0) return yield* removeLocked(environmentId);
        yield* replaceRoutesLocked(entry, remaining);
        const profile = Option.getOrNull(route.profile);
        if (profile !== null && isSshConnectionProfile(profile)) {
          yield* disconnectSsh(environmentId, profile);
        }
      }),
    );
  });

  const reorderRoutes = Effect.fn("EnvironmentRegistry.reorderRoutes")(function* (
    environmentId: EnvironmentId,
    routeIds: ReadonlyArray<string>,
  ) {
    yield* withLeaseLock(
      environmentId,
      Effect.gen(function* () {
        const entry = yield* userEntry(environmentId);
        const routes = connectionRoutes(entry);
        const byId = new Map(routes.map((route) => [connectionRouteId(route.target), route]));
        const reordered = routeIds.flatMap((id) => byId.get(id) ?? []);
        if (reordered.length !== routes.length || new Set(routeIds).size !== routes.length) {
          return yield* new ConnectionBlockedError({
            reason: "configuration",
            ...translatableDetail(msg("The route order must list every saved route once.")),
          });
        }
        if (reordered.every((route, index) => route === routes[index])) return;
        yield* replaceRoutesLocked(entry, reordered);
      }),
    );
  });

  const removeRelayEnvironments = Effect.fn("EnvironmentRegistry.removeRelayEnvironments")(
    function* () {
      const relayEnvironmentIds = [...(yield* SubscriptionRef.get(entries)).values()]
        .filter((entry) =>
          connectionRoutes(entry).some((route) => route.target._tag === "RelayConnectionTarget"),
        )
        .map((entry) => entry.target.environmentId);

      yield* Effect.forEach(
        relayEnvironmentIds,
        (environmentId) =>
          removeRoute(environmentId, RELAY_ROUTE_ID).pipe(
            Effect.catchTags({ EnvironmentNotRegisteredError: () => Effect.void }),
          ),
        {
          concurrency: "unbounded",
          discard: true,
        },
      );
    },
  );

  const retryNow = (environmentId: EnvironmentId) =>
    acquireSupervisor(environmentId).pipe(
      Effect.flatMap((supervisor) => supervisor.retryNow),
      Effect.catchTags({ EnvironmentNotRegisteredError: () => Effect.void }),
      Effect.withSpan("EnvironmentRegistry.retryNow"),
    );

  return { ...ctx, removeRoute, reorderRoutes, removeRelayEnvironments, retryNow };
}

function createRegistryState(ctx: ReturnType<typeof createRouteCommands>) {
  const {
    registrations,
    entries,
    serviceScopes,
    platformEnvironmentIds,
    withLeaseLock,
    getEntry,
    createServiceScope,
    acquireSupervisor,
    followStream,
    disconnectSsh,
  } = ctx;
  const setEnabled = Effect.fn("EnvironmentRegistry.setEnabled")(function* (
    environmentId: EnvironmentId,
    enabled: boolean,
  ) {
    yield* withLeaseLock(
      environmentId,
      Effect.gen(function* () {
        const entry = yield* getEntry(environmentId);
        const retryUnsupported = enabled && entry.unsupportedReason !== undefined;
        if (retryUnsupported && !hasSavedBearerRoute(entry)) {
          return yield* new ConnectionBlockedError({
            reason: "unsupported",
            detail: entry.unsupportedReason,
          });
        }
        if (entry.enabled === enabled && !retryUnsupported) {
          return;
        }
        if (!(yield* Ref.get(platformEnvironmentIds)).has(environmentId)) {
          yield* registrations.setEnabled(environmentId, enabled);
        }
        // A cached rejection can outlive a server update.
        const { unsupportedReason: _reason, serverUpdateRequired: _update, ...rest } = entry;
        const next: ConnectionCatalogEntry = { ...(retryUnsupported ? rest : entry), enabled };
        // Update the lease in place so the supervisor keeps its generation and
        // durable streams; `installEntryLocked` would tear it down instead.
        const lease = (yield* SubscriptionRef.get(serviceScopes)).get(environmentId);
        if (lease !== undefined) {
          yield* SubscriptionRef.update(serviceScopes, (current) => {
            const nextScopes = new Map(current);
            nextScopes.set(environmentId, { ...lease, entry: next });
            return nextScopes;
          });
        }
        yield* SubscriptionRef.update(entries, (current) => {
          const nextEntries = new Map(current);
          nextEntries.set(environmentId, next);
          return nextEntries;
        });
        if (lease !== undefined) {
          yield* enabled ? lease.supervisor.connect : lease.supervisor.disconnect;
        } else if (enabled) {
          yield* createServiceScope(next);
        }
        // The supervisor only owns the RPC session. A managed SSH backend and
        // its tunnel outlive it, so switching off tears those down as well.
        if (!enabled) {
          for (const route of connectionRoutes(entry)) {
            const profile = Option.getOrNull(route.profile);
            if (profile !== null && isSshConnectionProfile(profile)) {
              yield* disconnectSsh(environmentId, profile);
            }
          }
        }
      }),
    );
  });

  const state = Effect.fn("EnvironmentRegistry.state")(function* (environmentId: EnvironmentId) {
    const supervisor = yield* acquireSupervisor(environmentId);
    return yield* SubscriptionRef.get(supervisor.state);
  });
  const stateChanges = (environmentId: EnvironmentId) =>
    followStream(
      environmentId,
      Stream.unwrap(
        EnvironmentSupervisor.EnvironmentSupervisor.pipe(
          Effect.map((supervisor) => SubscriptionRef.changes(supervisor.state)),
        ),
      ),
    );

  return { ...ctx, setEnabled, state, stateChanges };
}

function createCompatibility(ctx: ReturnType<typeof createRegistryState>) {
  const { entries, serviceScopes, withLeaseLock } = ctx;
  const setCompatibility = Effect.fn("EnvironmentRegistry.setCompatibility")(function* (
    environmentId: EnvironmentId,
    error: ConnectionBlockedError | null,
  ) {
    yield* withLeaseLock(
      environmentId,
      Effect.gen(function* () {
        const entry = (yield* SubscriptionRef.get(entries)).get(environmentId);
        if (
          entry === undefined ||
          (entry.unsupportedReason === (error?.message ?? undefined) &&
            entry.serverUpdateRequired === (error?.serverUpdateRequired ?? undefined))
        )
          return;
        const {
          unsupportedReason: _previousReason,
          serverUpdateRequired: _previousUpdateRequired,
          ...rest
        } = entry;
        // Compatibility pauses connections without changing the user's saved on/off choice.
        const next: ConnectionCatalogEntry =
          error === null
            ? rest
            : {
                ...rest,
                unsupportedReason: error.message,
                ...(error.serverUpdateRequired === true ? { serverUpdateRequired: true } : {}),
              };
        const lease = (yield* SubscriptionRef.get(serviceScopes)).get(environmentId);
        if (lease !== undefined) {
          yield* SubscriptionRef.update(serviceScopes, (current) =>
            new Map(current).set(environmentId, { ...lease, entry: next }),
          );
          if (error !== null) yield* lease.supervisor.disconnect;
          else if (next.enabled) yield* lease.supervisor.connect;
        }
        yield* SubscriptionRef.update(entries, (current) =>
          new Map(current).set(environmentId, next),
        );
      }),
    );
  });

  return { ...ctx, setCompatibility };
}

/** @public */
export const make = Effect.gen(function* () {
  const registryContext = yield* loadRegistry();
  const leaseLockContext = createLeaseLock(registryContext);
  const supervisorScopesContext = createSupervisorScopes(
    leaseLockContext,
    (input) => learnRoutes(input),
    (id, error) => setCompatibility(id, error),
  );
  const registrationContext = createRegistryCommands(supervisorScopesContext);
  const platformInstallerContext = createPlatformInstaller(registrationContext);
  const platformReconciliationContext =
    yield* createPlatformReconciliation(platformInstallerContext);
  const removalContext = createRemoval(platformReconciliationContext);
  const routeLearningContext = createRouteLearning(removalContext);
  const routeCommandsContext = createRouteCommands(routeLearningContext);
  const registryStateContext = createRegistryState(routeCommandsContext);
  const compatibilityContext = createCompatibility(registryStateContext);
  const {
    connectivity,
    entries,
    networkStatus,
    serviceScopes,
    run,
    runStream,
    followStream,
    start,
    assertKnownAddress,
    register,
    reconcilePlatform,
    remove,
    learnRoutes,
    removeRoute,
    reorderRoutes,
    removeRelayEnvironments,
    retryNow,
    setEnabled,
    state,
    stateChanges,
    setCompatibility,
  } = compatibilityContext;
  yield* Effect.addFinalizer(() =>
    SubscriptionRef.get(serviceScopes).pipe(
      Effect.flatMap((current) =>
        Effect.forEach(current.values(), (lease) => Scope.close(lease.scope, Exit.void), {
          concurrency: "unbounded",
          discard: true,
        }),
      ),
    ),
  );
  yield* connectivity.changes.pipe(
    Stream.runForEach((status) => SubscriptionRef.set(networkStatus, status)),
    Effect.forkScoped,
  );

  return EnvironmentRegistry.of({
    entries,
    networkStatus,
    start,
    register,
    assertKnownAddress,
    reconcilePlatform,
    remove,
    removeRoute,
    reorderRoutes,
    removeRelayEnvironments,
    retryNow,
    setEnabled,
    setCompatibility,
    state,
    stateChanges,
    run,
    runStream,
    followStream,
  });
});

export const layer = Layer.effect(EnvironmentRegistry, make);

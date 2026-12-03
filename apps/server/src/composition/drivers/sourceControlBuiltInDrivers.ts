import type { SourceControlProviderKind } from "@exodus/contracts/workspace";
import type {
  SourceControlDriver,
  SourceControlDriverServices,
} from "@exodus/source-control-core/server/driver";
import * as SourceControlRateLimit from "@exodus/source-control-core/server/SourceControlRateLimit";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";

import {
  SourceControlDrivers,
  type SourceControlDriverEntry,
  type SourceControlDriverLookup,
} from "../../workspace/source-control/forge/SourceControlDrivers.ts";
import * as ServerSourceControlHost from "../../workspace/source-control/forge/ServerSourceControlHost.ts";
import { BUILT_IN_SOURCE_CONTROL_DRIVER_KINDS } from "./sourceControlDefinitions.ts";

export {
  SourceControlDrivers,
  fromEntries,
  type SourceControlDriverEntry,
} from "../../workspace/source-control/forge/SourceControlDrivers.ts";

const knownKinds = new Set<string>(BUILT_IN_SOURCE_CONTROL_DRIVER_KINDS);

const loadDriverModule = (
  kind: SourceControlProviderKind,
): Promise<{ readonly driver: SourceControlDriver }> => {
  switch (kind) {
    case "github":
      return import("@exodus/source-control-github/server/driver");
    case "gitlab":
      return import("@exodus/source-control-gitlab/server/driver");
    case "forgejo":
      return import("@exodus/source-control-forgejo/server/driver");
    case "bitbucket":
      return import("@exodus/source-control-bitbucket/server/driver");
    case "azure-devops":
      return import("@exodus/source-control-azure-devops/server/driver");
    default:
      return Promise.reject(new Error(`No source control driver is registered for '${kind}'.`));
  }
};

export const makeSourceControlDriverLookup = Effect.fn("SourceControlDrivers.make")(function* (
  loadModule: typeof loadDriverModule,
) {
  const driverContext = yield* Effect.context<SourceControlDriverServices | Scope.Scope>();
  const scope = yield* Effect.scope;
  const cache = new Map<SourceControlProviderKind, SourceControlDriverEntry>();
  const inflight = new Map<
    SourceControlProviderKind,
    Deferred.Deferred<SourceControlDriverEntry | undefined>
  >();

  const get: SourceControlDriverLookup["get"] = Effect.fn("SourceControlDrivers.get")((kind) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        if (!knownKinds.has(kind)) return undefined;
        const deferred = yield* Deferred.make<SourceControlDriverEntry | undefined>();
        const claim = yield* Effect.sync(() => {
          const hit = cache.get(kind);
          if (hit !== undefined) return { kind: "ready", entry: hit } as const;
          const pending = inflight.get(kind);
          if (pending !== undefined) return { kind: "loading", pending } as const;
          inflight.set(kind, deferred);
          return { kind: "claimed" } as const;
        });
        if (claim.kind === "ready") return claim.entry;
        if (claim.kind === "loading") return yield* restore(Deferred.await(claim.pending));
        const load = Effect.promise(() => loadModule(kind)).pipe(
          Effect.flatMap(({ driver }) =>
            driver.make.pipe(
              Effect.provideContext(driverContext),
              Effect.map((instance): SourceControlDriverEntry => ({
                driver: { kind: driver.kind, definition: driver.definition },
                instance,
              })),
            ),
          ),
        );
        // Initialization belongs to the layer, not to the first request.
        yield* load.pipe(
          Effect.interruptible,
          Effect.onExit((exit) =>
            Effect.sync(() => {
              if (Exit.isSuccess(exit)) cache.set(kind, exit.value);
              inflight.delete(kind);
            }).pipe(Effect.andThen(Deferred.done(deferred, exit))),
          ),
          Effect.forkIn(scope, { startImmediately: true }),
        );
        return yield* restore(Deferred.await(deferred));
      }),
    ),
  );

  const loadAll: SourceControlDriverLookup["loadAll"] = Effect.forEach(
    BUILT_IN_SOURCE_CONTROL_DRIVER_KINDS,
    get,
  ).pipe(
    Effect.map((entries) =>
      entries.filter((entry): entry is SourceControlDriverEntry => entry !== undefined),
    ),
  );

  return {
    get,
    peek: (kind) => cache.get(kind),
    loadAll,
  } satisfies SourceControlDriverLookup;
});

export const layer = Layer.effect(
  SourceControlDrivers,
  makeSourceControlDriverLookup(loadDriverModule),
).pipe(
  Layer.provideMerge(ServerSourceControlHost.layer),
  Layer.provideMerge(SourceControlRateLimit.layer),
);

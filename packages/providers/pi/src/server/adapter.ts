import { ProviderDriverKind, type ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import { makeLegacyProviderAdapterBridge } from "@exodus/provider-core/server/LegacyProviderAdapterBridge";
import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import * as ProviderContinuationRequests from "@exodus/provider-core/server/ProviderContinuationRequests";
import * as ProviderHost from "@exodus/provider-core/server/ProviderHost";
import { ProviderAdapterProtocolError } from "@exodus/provider-core/server/ProviderAdapter";
import {
  ProviderAdapterDriverCreateError,
  type ProviderAdapterDriver,
  type ProviderAdapterDriverCreateInput,
} from "@exodus/provider-core/server/adapterDriver";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { PiSettings } from "../settings.ts";
import { resolvePiInstanceEnvironment } from "./execution/usage.ts";
import { makePiRuntimeDriver } from "./piRuntime.ts";
import { buildInitialPiProviderSnapshot } from "./session/status.ts";
import { makePiTextGeneration } from "./session/textGeneration.ts";
import { provePiStrictForkCut } from "./session/sessionTree.ts";

export const PI_PROVIDER = ProviderDriverKind.make("pi");
const DEFAULT_PI_SETTINGS = Schema.decodeSync(PiSettings)({});

interface PiAdapterV2Options {
  readonly instanceId: ProviderInstanceId;
  readonly settings: PiSettings;
  readonly environment: NodeJS.ProcessEnv;
  readonly continuationRequests?: {
    readonly offer: (
      request: ProviderContinuationRequests.ProviderContinuationRequest,
    ) => Effect.Effect<void>;
  };
}

export type PiAdapterV2DriverEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | Path.Path
  | IdAllocator.IdAllocatorV2
  | McpProviderSessions.McpProviderSessions
  | ProviderHost.ProviderHost;

const makePiAdapterV2 = Effect.fn("makePiAdapterV2")(function* (options: PiAdapterV2Options) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const host = yield* ProviderHost.ProviderHost;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const env = yield* Effect.context<
    ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
  >();
  const textGen = yield* makePiTextGeneration(
    options.settings,
    options.environment,
    host.compatibility,
  );
  const runtimeDriver = makePiRuntimeDriver({
    instanceId: options.instanceId,
    settings: options.settings,
    processEnv: options.environment,
    host,
    listCatalogSnapshot: buildInitialPiProviderSnapshot(options.settings).pipe(
      Effect.map((draft) => ({
        ...draft,
        instanceId: options.instanceId,
        driver: PI_PROVIDER,
      })),
    ),
    completeText: (req) =>
      textGen
        .completeText(req)
        .pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner)),
  });
  return makeLegacyProviderAdapterBridge({
    driver: PI_PROVIDER,
    instanceId: options.instanceId,
    idAllocator,
    runtimeDriver: {
      ...runtimeDriver,
      openSession: (openInput) =>
        runtimeDriver.openSession(openInput).pipe(Effect.provideContext(env)),
      listCatalog: (catalogInput) =>
        runtimeDriver.listCatalog(catalogInput).pipe(Effect.provideContext(env)),
      completeText: (req) => runtimeDriver.completeText(req).pipe(Effect.provideContext(env)),
    },
  });
});

export const PiAdapterV2Driver = {
  driverKind: PI_PROVIDER,
  proveStrictForkCut: (...args: Parameters<typeof provePiStrictForkCut>) =>
    provePiStrictForkCut(...args).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderAdapterProtocolError({ driver: PI_PROVIDER, detail: cause.detail, cause }),
      ),
    ),
  configSchema: PiSettings,
  defaultConfig: (): PiSettings => DEFAULT_PI_SETTINGS,
  create: Effect.fn("PiAdapterV2Driver.create")(
    function* (input: ProviderAdapterDriverCreateInput<PiSettings>) {
      const host = yield* ProviderHost.ProviderHost;
      const path = yield* Path.Path;
      return yield* makePiAdapterV2({
        instanceId: input.instanceId,
        settings: { ...input.config, enabled: input.enabled },
        environment: yield* resolvePiInstanceEnvironment(
          input.environment,
          host.paths.baseDir,
          path,
        ),
      });
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapterDriverCreateError({
              driver: PI_PROVIDER,
              instanceId: input.instanceId,
              detail: "Failed to create Pi adapter.",
              cause,
            }),
        ),
      ),
  ),
} satisfies ProviderAdapterDriver<PiSettings, PiAdapterV2DriverEnv> & {
  readonly proveStrictForkCut: (
    ...args: Parameters<typeof provePiStrictForkCut>
  ) => Effect.Effect<
    Effect.Success<ReturnType<typeof provePiStrictForkCut>>,
    ProviderAdapterProtocolError,
    FileSystem.FileSystem
  >;
};

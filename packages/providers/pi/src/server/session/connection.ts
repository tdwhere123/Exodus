import type {
  ModelSelection,
  ProviderInteractionMode,
  RuntimeMode,
} from "@exodus/contracts/execution";
import {
  ProviderDriverKind,
  type EnvironmentId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { ProviderHost } from "@exodus/provider-core/server/ProviderHost";
import {
  AgentRuntimeSessionError,
  AgentRuntimeUnavailableError,
  type ResourceTrackerPort,
} from "@exodus/provider-core/server/AgentRuntimeProtocol";
import type {
  ExecutionRunIdentity,
  McpProviderSessionConfig,
} from "@exodus/provider-core/server/mcpSession";
import * as HostProcess from "@exodus/shared/HostProcess";
import type { AgentScopeShape } from "@exodus/shared/AgentScope";
import { getModelSelectionStringOptionValue } from "@exodus/shared/model";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type { PiSettings } from "../../settings.ts";
import {
  buildPiRpcLaunch,
  materializePiExodusMcpExtension,
  resolvePiLaunchArgs,
} from "../protocol/mcpInjection.ts";
import {
  makePiRpcConnection,
  piRecordField as recordField,
  piRecordString as recordString,
} from "../protocol/rpc.ts";
import {
  PiTransportGuardUnavailable,
  preparePiTransportGuard,
  resolvePiLaunchCommand,
  usesPinnedPiRuntime,
} from "../protocol/transportGuard.ts";
import {
  piForkEntry,
  piSessionHeaderNamesCwd,
  piSessionListing,
  provesPiForkCut,
  type PiForkBoundary,
} from "./sessionTree.ts";
import { selectProtectedPiSkills, type PiSkill } from "./skillFilter.ts";
import pins from "../../../../../../pins.json" with { type: "json" };
import { provisionMissingPiSearchTools } from "../execution/nativeSearchProvision.ts";
import { resolvePiAgentDirectories } from "../execution/usage.ts";

const PI_DRIVER_KIND = ProviderDriverKind.make("pi");
const isPiTransportGuardUnavailable = Schema.is(PiTransportGuardUnavailable);

export interface PiSessionConnectionInput {
  readonly threadId: ThreadId;
  readonly providerSessionId: string;
  readonly initialNativeThreadId?: string | undefined;
  readonly modelSelection: ModelSelection;
  readonly maintenanceOperationId?: string | undefined;
  readonly runtimePolicy: {
    readonly environmentId: EnvironmentId;
    readonly cwd: string;
    readonly runtimeMode: RuntimeMode;
    readonly interactionMode: ProviderInteractionMode;
  };
  readonly execution?:
    | {
        readonly identity: ExecutionRunIdentity;
        readonly allowedToolIds: readonly string[];
        readonly skills: ReadonlyArray<PiSkill>;
      }
    | undefined;
}

interface PiSessionConnectionOptions {
  readonly input: PiSessionConnectionInput;
  readonly settings: Pick<PiSettings, "binaryPath" | "launchArgs">;
  readonly environment: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly mcpSession: McpProviderSessionConfig | undefined;
  readonly scope: Scope.Scope;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly agentScope: Pick<AgentScopeShape, "wrap" | "stop">;
  readonly host: Pick<ProviderHost["Service"], "paths"> & ResourceTrackerPort["Service"];
  readonly protocolError: (detail: string) => AgentRuntimeSessionError;
}

const mapOpenSessionCacheFs =
  (fileSystem: FileSystem.FileSystem) =>
  <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem>) =>
    effect.pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.mapError((cause) =>
        isPiTransportGuardUnavailable(cause) && cause.reason !== undefined
          ? new AgentRuntimeUnavailableError({
              driver: PI_DRIVER_KIND,
              detail: cause.message,
              cause,
            })
          : new AgentRuntimeSessionError({
              driver: PI_DRIVER_KIND,
              operation: "openSession",
              detail: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
      ),
    );

const forkInPiRpc = Effect.fn("PiSessionConnection.forkInRpc")(function* (
  forkConnection: Effect.Success<ReturnType<typeof makePiRpcConnection>>,
  {
    sourceFile,
    boundary,
    providerThreadCreatedAt,
    strictNativeFork,
    path,
    cwd,
    protocolError,
  }: Pick<PiSessionConnectionOptions, "path" | "cwd" | "protocolError"> & {
    readonly sourceFile: string;
    readonly boundary: PiForkBoundary;
    readonly providerThreadCreatedAt: DateTime.Utc;
    readonly strictNativeFork: boolean;
  },
) {
  const readEntries = forkConnection.request({ type: "get_entries" });
  let sourceSessionId: string | undefined;
  if (strictNativeFork) {
    const sourceState = yield* forkConnection.request({ type: "get_state" });
    const openedFile = recordString(sourceState, "sessionFile");
    sourceSessionId = recordString(sourceState, "sessionId");
    if (
      sourceSessionId === undefined ||
      openedFile === undefined ||
      path.resolve(cwd, openedFile) !== path.resolve(cwd, sourceFile) ||
      boundary.type !== "entry" ||
      !provesPiForkCut(piSessionListing(yield* readEntries), boundary)
    ) {
      return yield* protocolError("Pi did not load the proven native fork boundary");
    }
  }
  const beforeEntry =
    boundary.type === "nothing"
      ? null
      : yield* piForkEntry(boundary, providerThreadCreatedAt, readEntries);
  if (beforeEntry !== null) {
    const result = yield* forkConnection.request({
      type: "fork",
      entryId: beforeEntry,
    });
    if (recordField(result, "cancelled") === true) {
      return yield* protocolError("A Pi extension cancelled the session fork");
    }
    if (strictNativeFork && recordField(result, "cancelled") !== false) {
      return yield* protocolError("Pi did not confirm the native fork");
    }
  }
  const state = yield* forkConnection.request({ type: "get_state" });
  const file = recordString(state, "sessionFile");
  const childSessionId = recordString(state, "sessionId");
  if (
    file === undefined ||
    path.resolve(cwd, file) === path.resolve(cwd, sourceFile) ||
    (strictNativeFork && (childSessionId === undefined || childSessionId === sourceSessionId))
  ) {
    return yield* protocolError("Pi fork did not create a distinct session file");
  }
  return file;
});

// Retain attribution only for a verified, live, pinned Pi connection.
const trackAuthorizedPiRoot = Effect.fn("PiSessionConnection.trackAuthorizedRoot")(function* (
  connection: Effect.Success<ReturnType<typeof makePiRpcConnection>>,
  connectionScope: Scope.Scope,
  { host, input }: Pick<PiSessionConnectionOptions, "host" | "input">,
  binary: PiSessionConnectionOptions["settings"]["binaryPath"],
  hasTransportGuard: boolean,
) {
  const trackRoot = host.trackLocalPiRoot;
  const identity = input.execution?.identity;
  if (hasTransportGuard && usesPinnedPiRuntime(binary) && identity !== undefined) {
    // Exit and scope close can race. Both await the same release.
    const release = yield* Effect.acquireRelease(
      trackRoot({
        pid: connection.pid,
        isLive: connection.isLive,
        threadId: input.threadId,
        bindingId: identity.bindingId,
        bindingGeneration: identity.bindingGeneration,
      }).pipe(Effect.flatMap(Effect.cached)),
      (release) => release,
    );
    yield* connection.exited.pipe(
      Effect.ensuring(release),
      Effect.ignore,
      Effect.forkIn(connectionScope),
    );
  }
});

const makePiConnectionStarter = (
  options: PiSessionConnectionOptions,
  extensionPath: string,
  launchArgs: readonly string[],
  protectedLaunch: Effect.Success<ReturnType<typeof preparePiTransportGuard>> | undefined,
) => {
  const { input, environment, cwd, mcpSession, scope, spawner, agentScope, host, protocolError } =
    options;
  const execution = input.execution;
  const binary = options.settings.binaryPath;
  const startConnection = Effect.fnUntraced(function* (sessionPath?: string) {
    const platform = yield* HostProcess.Platform;
    const connectionScope = yield* Scope.fork(scope, "sequential");
    return yield* Effect.gen(function* () {
      const rpcLaunch = yield* Effect.try({
        try: () =>
          buildPiRpcLaunch(
            {
              launchArgs: launchArgs,
              environment,
              threadId: input.threadId,
              mcpSession,
              extensionPath,
              sessionPath,
              runtimeMode: input.runtimePolicy.runtimeMode,
              ...(execution === undefined
                ? {}
                : {
                    requireAuthorizedContext: true,
                    requireTransportGuard: true,
                    toolCeiling: execution,
                    allowedSkills: execution.skills,
                  }),
            },
            platform,
          ),
        catch: (error) => protocolError(String(error)),
      });
      const launch =
        protectedLaunch?.(rpcLaunch) ?? (yield* resolvePiLaunchCommand(binary, rpcLaunch));
      if (input.maintenanceOperationId === undefined) {
        delete launch.env.EXODUS_PI_MAINTENANCE_OPERATION_ID;
      } else {
        launch.env.EXODUS_PI_MAINTENANCE_OPERATION_ID = input.maintenanceOperationId;
      }
      const scopedLaunch = yield* agentScope.wrap({
        command: launch.command,
        args: launch.args,
        name: "pi",
        threadId: input.threadId,
        env: launch.env,
      });
      // Finalizers run in reverse order: reap detached work after terminating Pi.
      const scopeUnit = scopedLaunch.unit;
      const stopScope =
        scopeUnit === undefined ? Effect.void : yield* Effect.cached(agentScope.stop(scopeUnit));
      yield* Effect.addFinalizer(() => stopScope);
      const connection = yield* makePiRpcConnection({
        command: scopedLaunch.command,
        args: scopedLaunch.args,
        cwd,
        env: launch.env,
      });
      yield* trackAuthorizedPiRoot(
        connection,
        connectionScope,
        { host, input },
        binary,
        protectedLaunch !== undefined,
      );
      // Its tools carry EXODUS_THREAD_ID, so port discovery must scan while Pi runs.
      yield* Effect.acquireRelease(Effect.sync(host.trackAgent), (release) => Effect.sync(release));
      // Detached children can keep stdout open after Pi exits.
      if (scopeUnit !== undefined) {
        yield* connection.exited.pipe(
          Effect.matchEffect({ onFailure: () => stopScope, onSuccess: () => stopScope }),
          Effect.forkIn(connectionScope),
        );
      }
      return { connection, scope: connectionScope };
    }).pipe(
      Effect.catchTags({ PiExecutableResolutionError: (error) => protocolError(error.message) }),
      Effect.provideService(Scope.Scope, connectionScope),
      Effect.onExit((exit) =>
        Exit.isFailure(exit) ? Scope.close(connectionScope, exit) : Effect.void,
      ),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
  });

  return startConnection;
};

const makePiCwdForker = (options: PiSessionConnectionOptions, launchArgs: readonly string[]) => {
  const { environment, cwd, path, spawner, protocolError } = options;
  const binary = options.settings.binaryPath;
  // CLI --fork uses Pi's own session format and sets the destination cwd. RPC
  // switch_session/clone alone would retain the source cwd.
  const forkSessionIntoCwd = Effect.fnUntraced(function* (
    sourceFile: string,
    boundary: PiForkBoundary,
    providerThreadCreatedAt: DateTime.Utc,
    strictNativeFork = false,
  ) {
    if (strictNativeFork && boundary.type !== "entry") {
      return yield* protocolError("Pi fork requires a proven native cut point");
    }
    const forkLaunch = buildPiRpcLaunch({
      launchArgs: launchArgs,
      environment,
      mcpSession: undefined,
      extensionPath: undefined,
      shortLived: true,
      disableExtensions: true,
      disableTools: true,
    });
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const sessionOption = strictNativeFork ? "--session" : "--fork";
        const forkArgs = [...forkLaunch.args, sessionOption, sourceFile];
        const launch = yield* resolvePiLaunchCommand(binary, {
          args: forkArgs,
          env: forkLaunch.env,
        });
        const forkConnection = yield* makePiRpcConnection({
          ...launch,
          cwd,
        });
        yield* Stream.fromQueue(forkConnection.events).pipe(
          Stream.runDrain,
          Effect.ignore,
          Effect.forkScoped,
        );
        return yield* forkInPiRpc(forkConnection, {
          sourceFile,
          boundary,
          providerThreadCreatedAt,
          strictNativeFork,
          path,
          cwd,
          protocolError,
        });
      }),
    ).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
  });

  return forkSessionIntoCwd;
};

// Launch and fork helpers share the enclosing open, recovery, or fork operation's span.
export const preparePiSessionConnection = Effect.fnUntraced(function* (
  options: PiSessionConnectionOptions,
) {
  const { input, settings, cwd, mcpSession, scope, fileSystem, path, host, protocolError } =
    options;
  const { execution } = input;
  const provideCacheFs = mapOpenSessionCacheFs(fileSystem);
  // Always inject the permission hook even without MCP credentials; otherwise Supervised becomes unrestricted.
  const extensionPath = yield* provideCacheFs(
    materializePiExodusMcpExtension(host.paths.providerStatusCacheDir),
  );
  const resolvedLaunchArgs = resolvePiLaunchArgs(settings.launchArgs);
  if (!resolvedLaunchArgs.ok) {
    return yield* protocolError(resolvedLaunchArgs.message);
  }
  const binary = settings.binaryPath;
  const platform = yield* HostProcess.Platform;
  if (
    execution?.allowedToolIds.some((id) => id === "grep" || id === "find") &&
    usesPinnedPiRuntime(binary)
  ) {
    const { agentDir } = resolvePiAgentDirectories(options.environment, host.paths.baseDir, path);
    const hostEntry = host.paths.documentWorker?.entrypoint ?? host.paths.documentWorker?.command;
    const arch = yield* HostProcess.Architecture;
    yield* Effect.tryPromise({
      try: () =>
        provisionMissingPiSearchTools({
          baseDir: host.paths.baseDir,
          agentDir,
          hostEntry,
          platform,
          arch,
          pins: pins.pi.nativeSearch,
        }),
      catch: (error) =>
        protocolError(
          "Could not prepare offline Pi search tools. Repair the Exodus installation. " +
            (error instanceof Error ? error.message : String(error)),
        ),
    });
  }
  const protectedSkills =
    execution === undefined ? undefined : selectProtectedPiSkills(execution.skills, platform);
  const protectedLaunch =
    execution === undefined || mcpSession === undefined
      ? undefined
      : yield* provideCacheFs(
          preparePiTransportGuard({
            binary,
            bridge: extensionPath,
            documentWorker: host.paths.documentWorker,
            session: mcpSession,
            model: input.modelSelection.model,
            effort: getModelSelectionStringOptionValue(input.modelSelection, "thinking") ?? "",
            skillPaths: (protectedSkills ?? []).map(({ path }) => path),
          }).pipe(
            Effect.provideService(Path.Path, path),
            Effect.provideService(Scope.Scope, scope),
          ),
        );
  const headerMatchesCwd = (file: string) =>
    piSessionHeaderNamesCwd(file, cwd).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
    );
  // Spawning on a session from another cwd would skip the handoff fork in registerThread.
  const initialSessionPath =
    input.initialNativeThreadId !== undefined &&
    (yield* headerMatchesCwd(input.initialNativeThreadId))
      ? input.initialNativeThreadId
      : undefined;

  const startConnection = makePiConnectionStarter(
    options,
    extensionPath,
    resolvedLaunchArgs.args,
    protectedLaunch,
  );
  const forkSessionIntoCwd = makePiCwdForker(options, resolvedLaunchArgs.args);

  const sessionFileInCwd = Effect.fnUntraced(function* (
    sessionFile: string,
    providerThreadCreatedAt: DateTime.Utc,
  ) {
    if (yield* headerMatchesCwd(sessionFile)) {
      return sessionFile;
    }
    return yield* forkSessionIntoCwd(sessionFile, { type: "nothing" }, providerThreadCreatedAt);
  });

  return { initialSessionPath, startConnection, forkSessionIntoCwd, sessionFileInCwd };
});

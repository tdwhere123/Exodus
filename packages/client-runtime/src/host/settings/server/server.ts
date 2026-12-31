import {
  DEFAULT_SERVER_SETTINGS,
  shouldRecommendDatabaseCompaction,
  type ServerConfig,
  type ServerLifecycleWelcomePayload,
} from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { UsageSummary } from "@exodus/contracts/execution";
import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import {
  createEnvironmentRpcCommand,
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "../../../transport/rpc/runtime.ts";
import * as EnvironmentRegistry from "../../connection/supervisor/registry.ts";
import { safeErrorLogAttributes } from "../../diagnostics/safeLog.ts";
import * as Persistence from "../../connection/storage/persistence.ts";
import { createWorkflowEnvironmentAtoms } from "../../../workflow/run/workflowEnvironment.ts";
import { createWorkflowProposalEnvironmentAtoms } from "../../../workflow/run/workflowProposalEnvironment.ts";
import {
  request,
  requestGuarded,
  type EnvironmentRpcInput,
} from "../../../transport/rpc/client.ts";
import { createGoogleProfileCommands } from "./googleProfile.ts";
import { recordFetchedWorkspaceSnapshot } from "./configSync.ts";
import { serverWelcomeStateChanges } from "./welcomeSync.ts";
import { createUpdateCommand, createConfigProjection } from "./updateCommand.ts";

export {
  type ServerUpdateStage,
  type ServerUpdateState,
  type ServerUpdateTarget,
  serverUpdateStateAtom,
  ServerUpdateResumeTimeoutError,
  ServerUpdateProgressIncompleteError,
  ServerUpdateTerminalError,
  matchesServerUpdateReadyEvent,
  matchesServerUpdateResumeEvent,
  validateServerUpdateReadyEvent,
  nudgeReconnectDuringUpdateRestart,
  waitForNextEnvironmentReconnect,
  runDesktopCommitWithReconnectObserver,
  waitForDesktopUpdateTarget,
  serverUpdateStateForProgressEvent,
  serverUpdateStateForServerVersion,
  serverUpdateFailure,
  localizeServerSelfUpdateError,
  serverUpdateFailureText,
  isLegacyUpdateHandoffLoss,
  resolveServerUpdateProgressResult,
} from "./serverUpdate.ts";

function createSettings<R, E>(ctx: ReturnType<typeof createUpdateCommand<R, E>>) {
  const { configValueAtom } = ctx;
  const settingsValueAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => get(configValueAtom(environmentId))?.settings ?? null).pipe(
      Atom.withLabel(`environment-data:server:settings:${environmentId}`),
    ),
  );
  const hiddenThreadTagsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const settings = get(settingsValueAtom(environmentId));
      if (settings?.hideTaggedThreads !== true) return null;
      // Tags are trimmed on write; trim hand-edited entries so " private" still matches.
      const tags = settings.hiddenThreadTags.map((tag) => tag.trim()).filter((tag) => tag !== "");
      return tags.length > 0 ? tags : null;
    }).pipe(
      // Trimming makes a new array on every settings push; keep equal lists stable.
      Atom.withEquality(
        (a: ReadonlyArray<string> | null, b: ReadonlyArray<string> | null) =>
          a === b ||
          (a !== null &&
            b !== null &&
            a.length === b.length &&
            a.every((tag, index) => tag === b[index])),
      ),
      Atom.withLabel(`environment-data:server:hidden-thread-tags:${environmentId}`),
    ),
  );
  const usagePricesAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const overrides = get(settingsValueAtom(environmentId))?.usagePriceOverrides ?? {};
      // Only changed prices should trigger another transcript scan. Settings
      // snapshots can recreate the same mapping in a different property order.
      return JSON.stringify(
        Object.keys(overrides)
          .sort()
          .map((model) => {
            const price = overrides[model]!;
            return [
              model,
              price.inputCostPerMillionTokens,
              price.outputCostPerMillionTokens,
              price.cacheReadCostPerMillionTokens,
              price.cacheWriteCostPerMillionTokens,
            ];
          }),
      );
    }).pipe(Atom.withLabel(`environment-data:server:usage-prices:${environmentId}`)),
  );
  const usageScanSettingsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const settings = get(settingsValueAtom(environmentId));
      const aliases = settings?.usageModelAliases ?? {};
      return JSON.stringify([
        get(usagePricesAtom(environmentId)),
        settings?.usageHistoryRetentionDays ?? DEFAULT_SERVER_SETTINGS.usageHistoryRetentionDays,
        Object.keys(aliases)
          .sort()
          .map((model) => [model, aliases[model]]),
      ]);
    }).pipe(Atom.withLabel(`environment-data:server:usage-scan-settings:${environmentId}`)),
  );
  // Settings snapshots rebuild the filter object; only a changed filter should touch the Usage tab.
  const usageModelFilterAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => get(settingsValueAtom(environmentId))?.usageModelFilter).pipe(
      Atom.withEquality((a, b) => JSON.stringify(a) === JSON.stringify(b)),
      Atom.withLabel(`environment-data:server:usage-model-filter:${environmentId}`),
    ),
  );
  const providersValueAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => get(configValueAtom(environmentId))?.providers ?? null).pipe(
      Atom.withLabel(`environment-data:server:providers:${environmentId}`),
    ),
  );

  return {
    ...ctx,
    settingsValueAtom,
    hiddenThreadTagsAtom,
    usageScanSettingsAtom,
    usageModelFilterAtom,
    providersValueAtom,
  };
}

function createWelcome<R, E>(ctx: ReturnType<typeof createSettings<R, E>>) {
  const { runtime, configScheduler, configConcurrency } = ctx;
  const welcomeStateFamily = Atom.family((environmentId: EnvironmentId) =>
    runtime
      .atom(serverWelcomeStateChanges(environmentId), { initialValue: null })
      .pipe(
        Atom.setIdleTTL(5 * 60_000),
        Atom.withLabel(`environment-data:server:welcome-state:${environmentId}`),
      ),
  );
  const welcomeFamily = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const result = get(welcomeStateFamily(environmentId));
      if (result._tag !== "Success") return result;
      return result.value === null
        ? AsyncResult.initial<ServerLifecycleWelcomePayload, never>(result.waiting)
        : AsyncResult.success(result.value, result);
    }).pipe(Atom.withLabel(`environment-data:server:welcome:${environmentId}`)),
  );
  const databaseStorage = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:server:database-storage",
    tag: WS_METHODS.serverGetDatabaseStorage,
    idleTtlMs: 0,
  });
  // Keyed by a JSON array of environment ids so one notice can list every machine.
  const databaseCompactionRecommendations = Atom.family((environmentIdsKey: string) => {
    const sources = (JSON.parse(environmentIdsKey) as EnvironmentId[]).map((environmentId) => ({
      environmentId,
      atom: databaseStorage({ environmentId, input: {} }),
    }));
    return Atom.make((get) =>
      sources
        .flatMap(({ environmentId, atom }) => {
          const result = get(atom);
          return result._tag === "Success" &&
            result.value !== null &&
            shouldRecommendDatabaseCompaction(result.value)
            ? [{ environmentId, status: result.value }]
            : [];
        })
        .sort((left, right) => right.status.reclaimableBytes - left.status.reclaimableBytes),
    ).pipe(
      Atom.withLabel(
        `environment-data:server:database-compaction-recommendations:${environmentIdsKey}`,
      ),
    );
  });
  const welcome = (target: {
    readonly environmentId: EnvironmentId;
    readonly input: EnvironmentRpcInput<typeof WS_METHODS.subscribeServerLifecycle>;
  }) => welcomeFamily(target.environmentId);
  const updateSettings = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:server:update-settings",
    tag: WS_METHODS.serverUpdateSettings,
    scheduler: configScheduler,
    concurrency: configConcurrency,
  });

  return { ...ctx, databaseStorage, databaseCompactionRecommendations, welcome, updateSettings };
}

function createServerTools<R, E>(ctx: ReturnType<typeof createWelcome<R, E>>) {
  const {
    runtime,
    configValueAtom,
    updateStateAtom,
    settingsValueAtom,
    hiddenThreadTagsAtom,
    usageModelFilterAtom,
    providersValueAtom,
    databaseStorage,
    databaseCompactionRecommendations,
  } = ctx;
  return {
    configValueAtom,
    ...createGoogleProfileCommands(runtime),
    runStorageCleanup: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:run-storage-cleanup",
      tag: WS_METHODS.serverRunStorageCleanup,
      concurrency: { mode: "singleFlight", key: ({ environmentId }) => environmentId },
    }),
    databaseStorage,
    databaseCompactionRecommendations,
    reclaimDatabaseSpace: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:reclaim-database-space",
      tag: WS_METHODS.serverReclaimDatabaseSpace,
      concurrency: { mode: "singleFlight", key: ({ environmentId }) => environmentId },
    }),
    storageCleanupReport: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:server:storage-cleanup-report",
      tag: WS_METHODS.serverGetStorageCleanupReport,
      idleTtlMs: 0,
    }),
    updateStateAtom,
    settingsValueAtom,
    hiddenThreadTagsAtom,
    usageModelFilterAtom,
    providersValueAtom,
    providerAuthState: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:provider:auth-state",
      tag: WS_METHODS.providerAuthSubscribe,
      idleTtlMs: 0,
    }),
    startProviderAuth: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:provider:auth-start",
      tag: WS_METHODS.providerAuthStart,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) => JSON.stringify([environmentId, input]),
      },
    }),
    respondProviderAuth: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:provider:auth-respond",
      tag: WS_METHODS.providerAuthRespond,
    }),
    completeProviderAuth: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:provider:auth-complete",
      tag: WS_METHODS.providerAuthComplete,
    }),
    cancelProviderAuth: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:provider:auth-cancel",
      tag: WS_METHODS.providerAuthCancel,
    }),
    removeProviderAuthMethod: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:provider:auth-remove-method",
      tag: WS_METHODS.providerAuthRemoveMethod,
    }),
    logoutProviderAuth: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:provider:auth-logout",
      tag: WS_METHODS.providerAuthLogout,
    }),
    traceDiagnostics: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:trace-diagnostics",
      tag: WS_METHODS.serverGetTraceDiagnostics,
    }),
    npmRelease: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:npm-release",
      tag: WS_METHODS.serverGetNpmRelease,
      staleTimeMs: 60_000,
      refreshIntervalMs: 5 * 60_000,
    }),
    processDiagnostics: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:process-diagnostics",
      tag: WS_METHODS.serverGetProcessDiagnostics,
      idleTtlMs: 0,
    }),
    hostResources: createEnvironmentQueryAtomFamily(runtime, {
      label: "environment-data:server:host-resources",
      idleTtlMs: 0,
      staleTimeMs: 5_000,
      execute: (input: EnvironmentRpcInput<typeof WS_METHODS.serverGetHostResources>) =>
        request(WS_METHODS.serverGetHostResources, input).pipe(Effect.timeout("5 seconds")),
    }),
  };
}

function createTelemetry<R, E>(ctx: ReturnType<typeof createWelcome<R, E>>) {
  const { runtime, configProjection, usageScanSettingsAtom, welcome } = ctx;
  return {
    processResourceHistory: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:process-resource-history",
      tag: WS_METHODS.serverGetProcessResourceHistory,
      staleTimeMs: 5_000,
      idleTtlMs: 0,
    }),
    ...createWorkflowEnvironmentAtoms(runtime),
    ...createWorkflowProposalEnvironmentAtoms(runtime),
    // A cold transcript scan is measured in seconds, so keep the result around
    // long enough that switching windows or re-rendering does not rescan. With
    // nothing to show yet, the server's last scan answers first, then a plain
    // read, then a read that waits for slow sources.
    usageSummary: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:usage-summary",
      tag: WS_METHODS.serverGetUsageSummary,
      staleTimeMs: 60_000,
      refreshTrigger: ({ environmentId }) => usageScanSettingsAtom(environmentId),
      execute: (input, emit, previous) => {
        const settled = (summary: UsageSummary) =>
          !summary.sources.some((source) => source.refreshing === true);
        const read = request(WS_METHODS.serverGetUsageSummary, input).pipe(
          Effect.filterOrElse(settled, (summary) =>
            emit(summary).pipe(
              Effect.andThen(
                request(WS_METHODS.serverGetUsageSummary, { ...input, awaitRefresh: true }),
              ),
              Effect.catch((error) =>
                Effect.logWarning("Could not refresh slow usage sources.").pipe(
                  Effect.annotateLogs({ ...safeErrorLogAttributes(error) }),
                  Effect.as(summary),
                ),
              ),
            ),
          ),
        );
        if (Option.isSome(previous)) return read;
        return request(WS_METHODS.serverGetUsageSummary, { ...input, provisional: true }).pipe(
          Effect.matchEffect({
            // The saved answer only speeds things up; without it the plain read still answers.
            onFailure: () => read,
            onSuccess: (saved) =>
              settled(saved) ? Effect.succeed(saved) : emit(saved).pipe(Effect.andThen(read)),
          }),
        );
      },
    }),
    resourceTelemetry: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:server:resource-telemetry",
      tag: WS_METHODS.subscribeResourceTelemetry,
      idleTtlMs: 0,
    }),
    resourceTelemetryHistory: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:resource-telemetry-history",
      tag: WS_METHODS.serverGetResourceTelemetryHistory,
      staleTimeMs: 5_000,
      idleTtlMs: 0,
    }),
    configProjection,
    welcome,
    consumeResetCredit: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:consume-reset-credit",
      tag: WS_METHODS.providerConsumeResetCredit,
      concurrency: {
        mode: "singleFlight",
        // Both ids are free-form strings; a delimiter could collide.
        key: ({ environmentId, input }) => JSON.stringify([environmentId, input]),
      },
    }),
  };
}

function createProviderCommands<R, E>(ctx: ReturnType<typeof createWelcome<R, E>>) {
  const {
    runtime,
    options,
    fetchedMachineCatalogsAtom,
    fetchedWorkspaceSnapshotsAtom,
    configValueAtom,
    updateServer,
  } = ctx;
  return {
    refreshProviders: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:refresh-providers",
      tag: WS_METHODS.serverRefreshProviders,
      // A rescan during the request must leave the stored basis behind the new stamp.
      onStart: ({ environmentId, input }, registry) =>
        registry
          .get(configValueAtom(environmentId))
          ?.providers.find((provider) => provider.instanceId === input.instanceId),
      execute: (input, registry, environmentId) => {
        const { instanceId, cwd } = input;
        const provider =
          instanceId === undefined || cwd === undefined
            ? undefined
            : registry
                .get(configValueAtom(environmentId))
                ?.providers.find((candidate) => candidate.instanceId === instanceId);
        return requestGuarded(WS_METHODS.serverRefreshProviders, {
          ...input,
          workspaceSnapshotsOnDemand: true,
          ...(options.usageLimitsCommand === true ? { usageLimitsCommand: true } : {}),
          ...(options.providerCatalogsOnDemand === true ? { providerCatalogsOnDemand: true } : {}),
          ...(options.omitRefreshedProviders === true ? { omitProviders: true } : {}),
          // The held lists are stale or missing, so the cwd snapshot brings the current ones.
          ...(provider?.catalogDigest !== undefined &&
          provider.loadedCatalogDigest !== provider.catalogDigest
            ? { machineCatalog: true }
            : {}),
        });
      },
      onSuccess: ({ environmentId, input }, registry, result, startedProvider) =>
        Effect.sync(() => {
          const { instanceId, cwd } = input;
          if (instanceId === undefined || cwd === undefined) return;
          const refreshed = result.providers.find((provider) => provider.instanceId === instanceId);
          if (refreshed?.catalogDigest !== undefined) {
            const catalog = {
              instanceId,
              digest: refreshed.catalogDigest,
              slashCommands: refreshed.slashCommands,
              skills: refreshed.skills,
            };
            registry.update(fetchedMachineCatalogsAtom(environmentId), (current) => [
              ...current.filter((entry) => entry.instanceId !== instanceId),
              catalog,
            ]);
          }
          registry.update(fetchedWorkspaceSnapshotsAtom(environmentId), (current) =>
            recordFetchedWorkspaceSnapshot(
              current,
              { instanceId, cwd, fresh: input.fresh === true },
              result.providers,
              startedProvider,
            ),
          );
        }),
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          JSON.stringify([
            environmentId,
            input.instanceId ?? null,
            input.cwd ?? null,
            input.fresh ?? false,
            input.refreshModels ?? false,
            input.modelCatalogOnly ?? false,
          ]),
      },
    }),
    updateProvider: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:update-provider",
      tag: WS_METHODS.serverUpdateProvider,
    }),
    updateServer,
  };
}

function createServerCommands<R, E>(ctx: ReturnType<typeof createWelcome<R, E>>) {
  const { runtime, configScheduler, configConcurrency, updateSettings } = ctx;
  return {
    stageServerUpdate: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:stage-update",
      tag: WS_METHODS.serverUpdateServer,
    }),
    upsertKeybinding: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:upsert-keybinding",
      tag: WS_METHODS.serverUpsertKeybinding,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    removeKeybinding: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:remove-keybinding",
      tag: WS_METHODS.serverRemoveKeybinding,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    updateSettings,
    mutateProviderInstance: updateSettings,
    signalProcess: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:signal-process",
      tag: WS_METHODS.serverSignalProcess,
    }),
    // Off the config lane: answering a card must not queue behind settings
    // edits. One answer per card at a time.
    answerSecretRequest: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:secrets:answer-request",
      tag: WS_METHODS.secretsAnswerRequest,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          JSON.stringify([environmentId, input.threadId, input.turnItemId]),
      },
    }),
    readProviderQuotas: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:read-provider-quotas",
      tag: WS_METHODS.serverGetProviderQuotas,
    }),
    refreshUsageRates: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:refresh-usage-rates",
      tag: WS_METHODS.serverRefreshUsageRates,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId }) => environmentId,
      },
    }),
    checkOtlpEndpoint: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:check-otlp-endpoint",
      tag: WS_METHODS.serverCheckOtlpEndpoint,
    }),
    checkSecretSource: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:check-secret-source",
      tag: WS_METHODS.serverCheckSecretSource,
    }),
    listTextGeneratorModels: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:list-text-generator-models",
      tag: WS_METHODS.serverListTextGeneratorModels,
    }),
    retryResourceTelemetry: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:retry-resource-telemetry",
      tag: WS_METHODS.serverRetryResourceTelemetry,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId }) => environmentId,
      },
    }),
  };
}

export {
  type ServerConfigSubscriptionOptions,
  type FetchedMachineCatalog,
  makeEnvironmentServerConfigState,
  hasFeatureFlag,
} from "./configSync.ts";

export type { EnvironmentServerWelcomeState } from "./welcomeSync.ts";

export type { ServerConfigProjection } from "./serverConfigProjection.ts";

export function createServerEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<
    EnvironmentRegistry.EnvironmentRegistry | Persistence.EnvironmentCacheStore | R,
    E
  >,
  options: {
    readonly initialConfigValueAtom: (
      environmentId: EnvironmentId,
    ) => Atom.Atom<ServerConfig | null>;
    readonly environmentThemes?: boolean;
    readonly usageLimitsCommand?: boolean;
    readonly providerCatalogsOnDemand?: boolean;
    readonly providerCatalogDigests?: boolean;
    readonly providerStatusDeltas?: boolean;
    /** Machine refresh replies carry no providers; the config stream already delivers them. */
    readonly omitRefreshedProviders?: boolean;
  },
) {
  const configProjectionContext = createConfigProjection(runtime, options);
  const updateCommandContext = createUpdateCommand(configProjectionContext);
  const settingsContext = createSettings(updateCommandContext);
  const welcomeContext = createWelcome(settingsContext);
  return {
    ...createServerTools(welcomeContext),
    ...createTelemetry(welcomeContext),
    ...createProviderCommands(welcomeContext),
    ...createServerCommands(welcomeContext),
  };
}

import type { CommandId } from "@exodus/contracts/protocol/identity";
import {
  isProviderAvailable,
  resolveProjectProviderInstanceEnabled,
  type ServerProvider,
  type ServerProviderModel,
} from "@exodus/contracts/host";
import type {
  OrchestrationV2ThreadProjection,
  ProviderOptionDescriptor,
  ProviderOptionSelection,
} from "@exodus/contracts/execution";
import type {
  OrchestratorMcpCapabilitiesInput,
  OrchestratorMcpCapabilitiesResult,
  OrchestratorMcpFailure,
  OrchestratorMcpModelOption,
  OrchestratorMcpTarget,
} from "@exodus/contracts/protocol/mcp";
import { getProviderOptionCurrentValue, withLegacyUltracodeEffort } from "@exodus/shared/model";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { ProviderAdapterRegistryV2 } from "../../../execution/engine/sessions/ProviderAdapterRegistry.ts";
import type * as ThreadManagementService from "../../../execution/engine/threads/ThreadManagementService.ts";
import type { ProjectService } from "../../../workspace/project/store/ProjectService.ts";
import type { ProviderRegistry } from "../../../execution/provider/registry/ProviderRegistry.ts";
import type { ServerSettingsService } from "../../../host/settings/serverSettings.ts";
import type { makeCallerContext } from "../access/callerContext.ts";
import type { McpInvocationScope } from "../../../protocol/command/McpInvocationContext.ts";
import { failure, threadManagementFailure } from "../access/threadAccess.ts";
import type { ResolvedTarget } from "./threadControl.ts";

/**
 * Large catalogs can list hundreds of models, so agents get a short list by
 * default and search for the rest.
 */
const LISTED_MODEL_LIMIT = 8;

/**
 * Lists visible models, keeping pinned models and limiting large catalogs by default.
 * Whole provider words select the provider; partial words filter models when any match.
 */
function listCapabilityModels(input: {
  readonly provider: ServerProvider;
  readonly preferences:
    | { readonly hiddenModels: ReadonlyArray<string>; readonly modelOrder: ReadonlyArray<string> }
    | undefined;
  readonly isPinned: (model: ServerProviderModel) => boolean;
  readonly searchTerms: ReadonlyArray<string>;
}) {
  const rank = new Map(input.preferences?.modelOrder.map((slug, index) => [slug, index]));
  const visible = input.provider.models
    .filter((model) => model.isCustom || !input.preferences?.hiddenModels.includes(model.slug))
    .toSorted((a, b) => (rank.get(a.slug) ?? rank.size) - (rank.get(b.slug) ?? rank.size));
  const { instanceId, driver, displayName } = input.provider;
  const providerText = `${instanceId} ${driver} ${displayName ?? ""}`.toLowerCase();
  // Whole ids like "codex-work" and their parts both name the provider.
  const providerWords = new Set([
    ...providerText.split(/\s+/),
    ...providerText.split(/[^\p{L}\p{N}]+/u),
  ]);
  const modelText = (model: ServerProviderModel) =>
    `${model.slug} ${model.name} ${model.subProvider ?? ""}`.toLowerCase();
  // Part of a provider word ("agent" in "claudeAgent") names the provider unless a model matches it.
  const modelTerms = input.searchTerms.filter(
    (term) =>
      !providerWords.has(term) &&
      (!providerText.includes(term) || visible.some((model) => modelText(model).includes(term))),
  );
  if (modelTerms.length > 0) {
    const matches = visible.filter((model) => {
      const text = modelText(model);
      return modelTerms.every((term) => text.includes(term));
    });
    const listed = matches.slice(0, LISTED_MODEL_LIMIT);
    return { listed, omitted: matches.length - listed.length };
  }
  const current = visible.filter((model) => !model.isLegacy);
  const shown = new Set(current.slice(0, LISTED_MODEL_LIMIT));
  const listed = visible.filter((model) => input.isPinned(model) || shown.has(model));
  return { listed, omitted: visible.length - listed.length };
}

/** Names advertised slugs to retry with: same last `/` segment first, else a short list. */
function advertisedModelsHint(models: ReadonlyArray<ServerProviderModel>, requested: string) {
  const lastSegment = (slug: string) => slug.slice(slug.lastIndexOf("/") + 1).toLowerCase();
  const wanted = lastSegment(requested);
  const close = models.filter((model) => lastSegment(model.slug) === wanted);
  if (close.length > 0) {
    return `Did you mean ${close
      .slice(0, LISTED_MODEL_LIMIT)
      .map((model) => model.slug)
      .join(", ")}?`;
  }
  const listed = models
    .toSorted((a, b) => Number(a.isLegacy ?? false) - Number(b.isLegacy ?? false))
    .slice(0, LISTED_MODEL_LIMIT);
  const omitted = models.length - listed.length;
  return `Advertised models: ${listed.map((model) => model.slug).join(", ")}${
    omitted > 0 ? ` and ${omitted} more; orchestrator_capabilities with search finds them` : ""
  }.`;
}

/** Option ids and allowed values are all a delegating agent needs; labels are UI copy. */
function capabilityModelOption(descriptor: ProviderOptionDescriptor): OrchestratorMcpModelOption {
  const defaultValue = getProviderOptionCurrentValue(descriptor);
  return {
    id: descriptor.id,
    values:
      descriptor.type === "boolean" ? [false, true] : descriptor.options.map((choice) => choice.id),
    ...(defaultValue === undefined ? {} : { default: defaultValue }),
  };
}

const advertisedModel = (provider: ServerProvider, model: string) =>
  provider.models.find((candidate) => candidate.slug === model) ??
  provider.models.find((candidate) =>
    candidate.aliases?.some((alias) => alias.toLowerCase() === model.toLowerCase()),
  );

/** A folder's own provider config can add models that only its workspace snapshot lists. */
export const withWorkspaceModels = (
  providers: ReadonlyArray<ServerProvider>,
  cwd: string | undefined,
): ReadonlyArray<ServerProvider> =>
  cwd === undefined
    ? providers
    : providers.map((provider) => {
        const models = provider.workspaceSnapshots?.find((snap) => snap.cwd === cwd)?.models;
        return models === undefined ? provider : { ...provider, models };
      });

const withV = (version: string) => (version.startsWith("v") ? version : `v${version}`);

/** A provider that lists no models accepts any slug. */
export const requireAdvertisedModel = (provider: ServerProvider, model: string) => {
  if (provider.models.length === 0 || advertisedModel(provider, model) !== undefined) {
    return Effect.void;
  }
  const updateRequired = provider.updateRequiredModels?.find(
    (candidate) => candidate.slug === model,
  );
  const detectedVersion = provider.installedVersion ?? provider.version;
  return Effect.fail(
    failure(
      "model_unavailable",
      updateRequired === undefined
        ? `Model ${model} is not advertised by provider ${provider.instanceId}. ${advertisedModelsHint(provider.models, model)}`
        : `Model ${model} needs provider ${provider.instanceId} at ${withV(updateRequired.minVersion)} or newer, but the detected CLI is ${detectedVersion === null ? "an unknown version" : withV(detectedVersion)}. Ask the user to update it or point the provider's binary path at a newer install.`,
    ),
  );
};

function providerConstraints(
  provider: ServerProvider | undefined,
  supportsOrchestrationV2: boolean,
): ReadonlyArray<string> {
  const constraints: Array<string> = [];
  if (!supportsOrchestrationV2) constraints.push("No V2 provider adapter is registered.");
  if (provider === undefined) return constraints;
  if (!isProviderAvailable(provider)) {
    constraints.push(provider.unavailableReason ?? "Provider driver is unavailable.");
  }
  if (!provider.enabled) {
    constraints.push("Provider instance is disabled.");
    // Disabled snapshots contain placeholders for installation, health, and auth.
    return constraints;
  }
  if (!provider.installed) constraints.push("Provider executable is not installed.");
  if (provider.status === "error" || provider.status === "disabled") {
    constraints.push(provider.message ?? `Provider status is ${provider.status}.`);
  }
  if (provider.auth.status === "unauthenticated") {
    constraints.push("Provider is not authenticated.");
  }
  return constraints;
}

/** exodus_thread_launch keeps a selection as given, so it can hold options its model does not have. */
function knownOptions(
  options: ReadonlyArray<ProviderOptionSelection> | undefined,
  descriptors: ReadonlyArray<ProviderOptionDescriptor> | undefined,
): ReadonlyArray<ProviderOptionSelection> | undefined {
  if (options === undefined || descriptors === undefined) return options;
  return options.filter((option) => descriptors.some((descriptor) => descriptor.id === option.id));
}

/** Skip checks without descriptors; reject duplicate IDs because consumers disagree on precedence. */
function invalidOptionSelections(
  selections: ReadonlyArray<ProviderOptionSelection>,
  descriptors: ReadonlyArray<ProviderOptionDescriptor> | undefined,
): ReadonlyArray<string> {
  const problems: Array<string> = [];
  const seen = new Set<string>();
  for (const selection of selections) {
    if (seen.has(selection.id)) {
      problems.push(`Option ${selection.id} was specified more than once.`);
      continue;
    }
    seen.add(selection.id);
    if (descriptors === undefined) continue;
    const descriptor = descriptors.find((candidate) => candidate.id === selection.id);
    if (descriptor === undefined) {
      const known = descriptors.map((candidate) => candidate.id).join(", ");
      problems.push(`Unknown option ${selection.id}; supported options: ${known || "none"}.`);
      continue;
    }
    if (descriptor.type === "boolean" && typeof selection.value !== "boolean") {
      problems.push(`Option ${selection.id} expects a boolean value.`);
      continue;
    }
    if (
      descriptor.type === "select" &&
      !descriptor.options.some((choice) => choice.id === selection.value)
    ) {
      const choices = descriptor.options.map((choice) => choice.id).join(", ");
      problems.push(`Option ${selection.id} must be one of: ${choices}.`);
    }
  }
  return problems;
}

interface CapabilitiesDependencies {
  readonly threadManagement: Pick<
    ThreadManagementService.ThreadManagementService["Service"],
    "assertProviderInstanceEnabled" | "isProviderInstanceEnabledForProject"
  >;
  readonly callerContext: Pick<ReturnType<typeof makeCallerContext>, "loadCaller">;
  readonly providerRegistry: Pick<
    ProviderRegistry["Service"],
    "getProviders" | "refreshInstance" | "refreshWorkspaceSnapshot"
  >;
  readonly providerAdapters: Pick<ProviderAdapterRegistryV2["Service"], "list">;
  readonly projects: Pick<ProjectService["Service"], "getById" | "workspaceScanDirectory">;
  readonly serverSettings: Pick<ServerSettingsService["Service"], "getSettings">;
}

export const makeCapabilities = (deps: CapabilitiesDependencies) => {
  const loadProviders = deps.providerRegistry.getProviders;

  /** The folder the composer's model picker scans for this thread. */
  const parentWorkspaceCwd = (parent: Pick<OrchestrationV2ThreadProjection, "thread">) =>
    parent.thread.worktreePath
      ? Effect.succeed(parent.thread.worktreePath)
      : deps.projects.getById(parent.thread.projectId).pipe(
          Effect.map((project) =>
            Option.getOrUndefined(Option.map(project, ({ workspaceRoot }) => workspaceRoot)),
          ),
          Effect.orElseSucceed(() => undefined),
        );

  const scanWorkspace = (instanceId: ServerProvider["instanceId"], cwd: string) =>
    deps.projects
      .workspaceScanDirectory(cwd)
      .pipe(
        Effect.flatMap((scanCwd) =>
          deps.providerRegistry.refreshWorkspaceSnapshot({ instanceId, cwd, scanCwd }),
        ),
      );

  const loadOrchestrationCapableInstanceIds = () =>
    deps.providerAdapters.list().pipe(Effect.map((instanceIds) => new Set(instanceIds)));

  /** Background agents miss foreground-only health probes; re-probe once before refusing. */
  const assertTargetEnabledForProject = (
    parent: Pick<OrchestrationV2ThreadProjection, "thread">,
    commandId: CommandId,
    target: ResolvedTarget,
  ) =>
    deps.threadManagement
      .assertProviderInstanceEnabled({
        projectId: parent.thread.projectId,
        commandId,
        instanceId: target.modelSelection.instanceId,
      })
      .pipe(Effect.mapError(threadManagementFailure));

  // Shares OrchestratorMcpService.resolveTarget's span when resolving a driver-only target.
  const resolveDriverInstanceId = Effect.fnUntraced(function* (
    parent: Pick<OrchestrationV2ThreadProjection, "thread">,
    requestedDriver: NonNullable<OrchestratorMcpTarget["driverKind"]>,
    providers: ReadonlyArray<ServerProvider>,
    capableIds: ReadonlySet<ServerProvider["instanceId"]>,
    skipProjectEnablementFilter: boolean,
  ) {
    const candidates = providers.filter(
      (p) => p.driver === requestedDriver && capableIds.has(p.instanceId),
    );
    if (candidates.length === 0) {
      return yield* failure(
        "provider_unavailable",
        `No V2 provider adapter is registered for driver ${requestedDriver}.`,
      );
    }
    const healthy = candidates.filter((c) => providerConstraints(c, true).length === 0);
    const inherited = healthy.find((c) => c.instanceId === parent.thread.modelSelection.instanceId);
    const ordered = [
      ...(inherited === undefined ? [] : [inherited]),
      ...healthy.filter((c) => c !== inherited),
    ];
    for (const candidate of ordered) {
      if (
        skipProjectEnablementFilter ||
        (yield* deps.threadManagement.isProviderInstanceEnabledForProject({
          projectId: parent.thread.projectId,
          instanceId: candidate.instanceId,
        }))
      ) {
        return candidate.instanceId;
      }
    }
    return yield* failure(
      "provider_unavailable",
      healthy.length === 0
        ? `No available V2 provider instance for driver ${requestedDriver}.`
        : `No instance of driver ${requestedDriver} is enabled for this project.`,
    );
  });

  const resolveTarget = Effect.fn("OrchestratorMcpService.resolveTarget")(function* (input: {
    readonly parent: Pick<OrchestrationV2ThreadProjection, "thread">;
    readonly target: OrchestratorMcpTarget | undefined;
    readonly providers: ReadonlyArray<ServerProvider>;
    /** Receipt replays bypass current settings because they start no work. Dispatch must reuse the checked command ID. */
    readonly skipProjectEnablementFilter?: boolean;
  }): Effect.fn.Return<ResolvedTarget, OrchestratorMcpFailure> {
    const requestedDriver = input.target?.driverKind;
    const capableIds = yield* loadOrchestrationCapableInstanceIds();
    const instanceId =
      input.target?.providerInstanceId ??
      (requestedDriver !== undefined
        ? yield* resolveDriverInstanceId(
            input.parent,
            requestedDriver,
            input.providers,
            capableIds,
            input.skipProjectEnablementFilter === true,
          )
        : input.parent.thread.modelSelection.instanceId);

    const provider = input.providers.find((candidate) => candidate.instanceId === instanceId);
    if (provider === undefined) {
      return yield* failure(
        "provider_unavailable",
        `Provider instance ${instanceId} is not registered.`,
      );
    }
    if (requestedDriver !== undefined && provider.driver !== requestedDriver) {
      return yield* failure(
        "invalid_request",
        `Provider instance ${instanceId} uses driver ${provider.driver}, not ${requestedDriver}.`,
      );
    }
    const constraints = providerConstraints(provider, capableIds.has(provider.instanceId));
    if (constraints.length > 0) {
      return yield* failure(
        "provider_unavailable",
        `Provider ${instanceId} cannot run a child task: ${constraints.join(" ")}`,
      );
    }

    const inherited = input.parent.thread.modelSelection;
    const requestedModel = input.target?.model;
    const model =
      requestedModel ??
      (instanceId === inherited.instanceId ? inherited.model : provider.models[0]?.slug);
    if (model === undefined) {
      return yield* failure(
        "model_unavailable",
        `Provider ${instanceId} has no model available for inheritance.`,
      );
    }
    if (requestedModel !== undefined) yield* requireAdvertisedModel(provider, model);
    const advertised = advertisedModel(provider, model);
    const descriptors = advertised?.capabilities?.optionDescriptors;
    const requestedOptions = withLegacyUltracodeEffort(descriptors, input.target?.options);
    if (requestedOptions !== undefined) {
      const invalid = invalidOptionSelections(requestedOptions, descriptors);
      if (invalid.length > 0) {
        return yield* failure(
          "invalid_request",
          `Model ${model} on provider ${instanceId} rejected options: ${invalid.join(" ")}`,
        );
      }
    }

    const inheritsOptions =
      instanceId === inherited.instanceId &&
      (advertised?.slug ?? model) ===
        (advertisedModel(provider, inherited.model)?.slug ?? inherited.model);
    const inheritedOptions = inheritsOptions
      ? knownOptions(withLegacyUltracodeEffort(descriptors, inherited.options), descriptors)
      : undefined;
    const options =
      requestedOptions === undefined
        ? inheritedOptions
        : [
            ...new Map(
              (requestedOptions.length === 0 ? [] : (inheritedOptions ?? []))
                .concat(requestedOptions)
                .map((selection) => [selection.id, selection]),
            ).values(),
          ];
    return {
      modelSelection: { instanceId, model, ...(options === undefined ? {} : { options }) },
      supportedRuntimeModes: provider.supportedRuntimeModes,
    };
  });

  const resolveTargetRechecking = (
    input: Parameters<typeof resolveTarget>[0] & { readonly cwd: string | undefined },
  ) => {
    const instanceId =
      input.target?.providerInstanceId ??
      (input.target?.driverKind === undefined
        ? input.parent.thread.modelSelection.instanceId
        : undefined);
    const resolved = resolveTarget({
      ...input,
      providers: withWorkspaceModels(input.providers, input.cwd),
    });
    if (instanceId === undefined) return resolved;
    return resolved.pipe(
      Effect.catchIf(
        (error) => error.code === "provider_unavailable" || error.code === "model_unavailable",
        () =>
          (input.cwd === undefined
            ? deps.providerRegistry.refreshInstance(instanceId)
            : deps.providerRegistry
                .refreshInstance(instanceId)
                .pipe(Effect.andThen(scanWorkspace(instanceId, input.cwd)))
          ).pipe(
            Effect.flatMap((providers) =>
              resolveTarget({ ...input, providers: withWorkspaceModels(providers, input.cwd) }),
            ),
          ),
      ),
    );
  };

  const capabilities = Effect.fn("OrchestratorMcpService.capabilities")(function* (
    scope: McpInvocationScope,
    input: OrchestratorMcpCapabilitiesInput = {},
  ) {
    const { parent, limits } = yield* deps.callerContext.loadCaller(scope, []);
    const cwd = parent === undefined ? undefined : yield* parentWorkspaceCwd(parent);
    const machineProviders = yield* loadProviders;
    const unscanned =
      cwd === undefined
        ? []
        : machineProviders.filter(
            (p) => p.enabled && !p.workspaceSnapshots?.some((snap) => snap.cwd === cwd),
          );
    if (cwd !== undefined && unscanned.length > 0) {
      yield* Effect.forEach(unscanned, (p) => scanWorkspace(p.instanceId, cwd), {
        concurrency: "unbounded",
        discard: true,
      });
    }
    const providers = withWorkspaceModels(
      unscanned.length > 0 ? yield* loadProviders : machineProviders,
      cwd,
    );
    const capableIds = yield* loadOrchestrationCapableInstanceIds();
    const settings = yield* deps.serverSettings.getSettings.pipe(
      Effect.mapError(() => failure("orchestration_error", "Unable to read server settings.")),
    );
    const inherited = parent?.thread.modelSelection;
    const searchTerms = input.search?.toLowerCase().split(/\s+/).filter(Boolean) ?? [];
    const inheritedDescriptors = providers
      .find((p) => p.instanceId === inherited?.instanceId)
      ?.models.find((m) => m.slug === inherited?.model)?.capabilities?.optionDescriptors;
    return {
      parentThreadId: parent?.thread.id ?? null,
      inheritedProviderInstanceId: inherited?.instanceId ?? null,
      inheritedModel: inherited?.model ?? null,
      inheritedOptions: knownOptions(inherited?.options, inheritedDescriptors) ?? [],
      runtimeMode: limits.runtimeMode,
      interactionMode: limits.interactionMode,
      providers: providers.map((provider) => {
        // Snapshots list instances any project enables; delegate_task checks the caller's project.
        const enabledForCaller =
          parent === undefined ||
          resolveProjectProviderInstanceEnabled(
            settings,
            parent.thread.projectId,
            provider.instanceId,
          );
        const constraints = providerConstraints(
          enabledForCaller ? provider : { ...provider, enabled: false },
          capableIds.has(provider.instanceId),
        );
        const { listed, omitted } = listCapabilityModels({
          provider,
          preferences: settings.providerModelPreferences?.[provider.instanceId],
          searchTerms,
          isPinned: (model) =>
            model.isCustom ||
            (inherited?.instanceId === provider.instanceId && inherited.model === model.slug) ||
            (settings.favorites ?? []).some(
              (fav) => fav.provider === provider.instanceId && fav.model === model.slug,
            ),
        });
        return {
          providerInstanceId: provider.instanceId,
          driverKind: provider.driver,
          displayName: provider.displayName ?? null,
          models: listed.map((model) => {
            const options = model.capabilities?.optionDescriptors ?? [];
            return {
              id: model.slug,
              ...(model.name.toLowerCase() === model.slug.toLowerCase()
                ? {}
                : { label: model.name }),
              ...(options.length === 0 ? {} : { options: options.map(capabilityModelOption) }),
            };
          }),
          ...(omitted === 0 ? {} : { omittedModels: omitted }),
          ...((provider.supportedRuntimeModes?.length ?? 0) > 0
            ? { runtimeModes: [...provider.supportedRuntimeModes!] }
            : {}),
          canRunChildTask: constraints.length === 0,
          canRunCrossProviderChildTask: constraints.length === 0,
          constraints: [...constraints],
        };
      }),
      features: {
        appOwnedSubagents: true,
        asyncPolling: true,
        cancellation: true,
        batchThreadCreation: true,
        threadManagement: true,
        incrementalThreadRead: true,
        scheduledTasks: false,
        maxBatchThreads: 20,
      },
    } satisfies OrchestratorMcpCapabilitiesResult;
  });

  return {
    capabilities,
    loadProviders,
    parentWorkspaceCwd,
    resolveTargetRechecking,
    assertTargetEnabledForProject,
  };
};

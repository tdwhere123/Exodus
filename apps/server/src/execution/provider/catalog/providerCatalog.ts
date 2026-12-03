import type {
  ModelSelection,
  ProviderOptionDescriptor,
  ProviderOptionSelection,
  RuntimeMode,
} from "@exodus/contracts/execution";
import { isProviderAvailable, type ServerProvider } from "@exodus/contracts/host";
import type { ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import { withLegacyUltracodeEffort } from "@exodus/shared/model";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export class ChildProviderTargetError extends Schema.TaggedError<ChildProviderTargetError>()(
  "ChildProviderTargetError",
  {
    code: Schema.Literals(["provider_unavailable", "model_unavailable", "invalid_request"]),
    message: Schema.String,
  },
) {}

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

export const advertisedModel = (provider: ServerProvider, model: string) =>
  provider.models.find((candidate) => candidate.slug === model) ??
  provider.models.find((candidate) =>
    candidate.aliases?.some((alias) => alias.toLowerCase() === model.toLowerCase()),
  );

export const providerInstanceConstraints = (
  provider: ServerProvider | undefined,
  supportsOrchestrationV2: boolean,
): ReadonlyArray<string> => {
  const constraints: Array<string> = [];
  if (!supportsOrchestrationV2) constraints.push("No V2 provider adapter is registered.");
  if (provider === undefined) return constraints;
  if (!isProviderAvailable(provider)) {
    constraints.push(provider.unavailableReason ?? "Provider driver is unavailable.");
  }
  if (!provider.enabled) {
    constraints.push("Provider instance is disabled.");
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
};

/** exodus_thread_launch keeps a selection as given, so it can hold options its model does not have. */
export const knownProviderOptions = (
  options: ReadonlyArray<ProviderOptionSelection> | undefined,
  descriptors: ReadonlyArray<ProviderOptionDescriptor> | undefined,
): ReadonlyArray<ProviderOptionSelection> | undefined => {
  if (options === undefined || descriptors === undefined) return options;
  return options.filter((option) => descriptors.some((descriptor) => descriptor.id === option.id));
};

export const invalidProviderOptionSelections = (
  selections: ReadonlyArray<ProviderOptionSelection>,
  descriptors: ReadonlyArray<ProviderOptionDescriptor> | undefined,
): ReadonlyArray<string> => {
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
};

export interface ChildProviderTarget {
  readonly modelSelection: ModelSelection;
  readonly supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined;
}

export interface ChildProviderTargetRequest {
  readonly driverKind?: ServerProvider["driver"] | undefined;
  readonly providerInstanceId?: ProviderInstanceId | undefined;
  readonly model?: string | undefined;
  readonly options?: ReadonlyArray<ProviderOptionSelection> | undefined;
}

const selectDriverInstanceId = Effect.fnUntraced(function* (input: {
  readonly parentInstanceId: ProviderInstanceId;
  readonly requestedDriver: NonNullable<ChildProviderTargetRequest["driverKind"]>;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly capableIds: ReadonlySet<ProviderInstanceId>;
  readonly skipProjectEnablementFilter: boolean;
  readonly isEnabledForProject: (instanceId: ProviderInstanceId) => Effect.Effect<boolean>;
}) {
  const candidates = input.providers.filter(
    (provider) =>
      provider.driver === input.requestedDriver && input.capableIds.has(provider.instanceId),
  );
  if (candidates.length === 0) {
    return yield* new ChildProviderTargetError({
      code: "provider_unavailable",
      message: `No V2 provider adapter is registered for driver ${input.requestedDriver}.`,
    });
  }
  const healthy = candidates.filter(
    (candidate) => providerInstanceConstraints(candidate, true).length === 0,
  );
  const inherited = healthy.find((candidate) => candidate.instanceId === input.parentInstanceId);
  const ordered = [
    ...(inherited === undefined ? [] : [inherited]),
    ...healthy.filter((candidate) => candidate !== inherited),
  ];
  for (const candidate of ordered) {
    if (
      input.skipProjectEnablementFilter ||
      (yield* input.isEnabledForProject(candidate.instanceId))
    ) {
      return candidate.instanceId;
    }
  }
  return yield* new ChildProviderTargetError({
    code: "provider_unavailable",
    message:
      healthy.length === 0
        ? `No available V2 provider instance for driver ${input.requestedDriver}.`
        : `No instance of driver ${input.requestedDriver} is enabled for this project.`,
  });
});

export const resolveChildProviderTarget = Effect.fn("resolveChildProviderTarget")(
  function* (input: {
    readonly parent: {
      readonly modelSelection: ModelSelection;
    };
    readonly target: ChildProviderTargetRequest | undefined;
    readonly providers: ReadonlyArray<ServerProvider>;
    readonly capableIds: ReadonlySet<ProviderInstanceId>;
    readonly skipProjectEnablementFilter?: boolean | undefined;
    readonly isEnabledForProject: (instanceId: ProviderInstanceId) => Effect.Effect<boolean>;
  }): Effect.fn.Return<ChildProviderTarget, ChildProviderTargetError> {
    const requestedDriver = input.target?.driverKind;
    const instanceId =
      input.target?.providerInstanceId ??
      (requestedDriver !== undefined
        ? yield* selectDriverInstanceId({
            parentInstanceId: input.parent.modelSelection.instanceId,
            requestedDriver,
            providers: input.providers,
            capableIds: input.capableIds,
            skipProjectEnablementFilter: input.skipProjectEnablementFilter === true,
            isEnabledForProject: input.isEnabledForProject,
          })
        : input.parent.modelSelection.instanceId);
    const provider = input.providers.find((candidate) => candidate.instanceId === instanceId);
    if (provider === undefined) {
      return yield* new ChildProviderTargetError({
        code: "provider_unavailable",
        message: `Provider instance ${instanceId} is not registered.`,
      });
    }
    if (requestedDriver !== undefined && provider.driver !== requestedDriver) {
      return yield* new ChildProviderTargetError({
        code: "invalid_request",
        message: `Provider instance ${instanceId} uses driver ${provider.driver}, not ${requestedDriver}.`,
      });
    }
    const constraints = providerInstanceConstraints(
      provider,
      input.capableIds.has(provider.instanceId),
    );
    if (constraints.length > 0) {
      return yield* new ChildProviderTargetError({
        code: "provider_unavailable",
        message: `Provider ${instanceId} cannot run a child task: ${constraints.join(" ")}`,
      });
    }
    const inherited = input.parent.modelSelection;
    const requestedModel = input.target?.model;
    const model =
      requestedModel ??
      (instanceId === inherited.instanceId ? inherited.model : provider.models[0]?.slug);
    if (model === undefined) {
      return yield* new ChildProviderTargetError({
        code: "model_unavailable",
        message: `Provider ${instanceId} has no model available for inheritance.`,
      });
    }
    const advertised = advertisedModel(provider, model);
    const descriptors = advertised?.capabilities?.optionDescriptors;
    const requestedOptions = withLegacyUltracodeEffort(descriptors, input.target?.options);
    if (requestedOptions !== undefined) {
      const invalid = invalidProviderOptionSelections(requestedOptions, descriptors);
      if (invalid.length > 0) {
        return yield* new ChildProviderTargetError({
          code: "invalid_request",
          message: `Model ${model} on provider ${instanceId} rejected options: ${invalid.join(" ")}`,
        });
      }
    }
    const inheritsOptions =
      instanceId === inherited.instanceId &&
      (advertised?.slug ?? model) ===
        (advertisedModel(provider, inherited.model)?.slug ?? inherited.model);
    const inheritedOptions = inheritsOptions
      ? knownProviderOptions(withLegacyUltracodeEffort(descriptors, inherited.options), descriptors)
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
  },
);

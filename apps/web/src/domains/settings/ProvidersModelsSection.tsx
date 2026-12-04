import { T, useGT, Var } from "gt-react";
import { useId, useState } from "react";

import { ProviderMark } from "~/ui/brand/ProviderMark";
import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { ArrowClockwise } from "~/ui/icons";
import { ExpandableSearch } from "~/ui/motion/ExpandableSearch";
import { SegmentedControl, type SegmentedControlItem } from "~/ui/navigation/SegmentedControl";
import { Button } from "~/ui/primitives/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";
import { Switch } from "~/ui/primitives/switch";
import { ProviderAuthDirectory } from "./providers/ProviderAuthDirectory";
import type { ProviderAuthActions, UpstreamProviderAuthItem } from "./providers/providerAuthModel";
import { ProviderModelsAccordion } from "./providers/ProviderModelsAccordion";
import type {
  IdleCompactionPreference,
  ModelOption,
  ModelProviderItem,
  ModelsSettingsData,
  ProviderModelEntry,
  ReasoningEffortLevel,
  RuntimeHealthStatus,
} from "./settingsTypes";
import "./settings.css";

export interface ProvidersModelsSectionProps {
  readonly models: ModelsSettingsData;
  readonly providerDirectory?: ReadonlyArray<UpstreamProviderAuthItem> | undefined;
  readonly providerAuth?: ProviderAuthActions | undefined;
  readonly initialExpandedProviderId?: string | null | undefined;
  readonly onRefreshRuntime?: () => void;
  readonly onConfigureProvider?: ((providerId: string) => void) | undefined;
  readonly onChangeDefaultModel?: ((modelId: string) => void) | undefined;
  readonly onChangeFallbackModel?: ((modelId: string | null) => void) | undefined;
  readonly onChangeReasoningEffort?: (effort: ReasoningEffortLevel) => void;
  readonly onChangeIdleCompaction?: ((mode: IdleCompactionPreference) => void) | undefined;
  readonly onToggleProviderUpdateChecks?: ((enabled: boolean) => void) | undefined;
  readonly onToggleModelVisibility?: ((modelId: string, visible: boolean) => void) | undefined;
  readonly onToggleModelFavorite?: ((modelId: string) => void) | undefined;
  readonly onAddCustomModel?: ((providerId: string, slug: string) => void) | undefined;
  readonly onDeleteCustomModel?: ((providerId: string, modelId: string) => void) | undefined;
}

const NO_FALLBACK_VALUE = "__none__";

function renderRuntimeStatus(status: RuntimeHealthStatus) {
  switch (status) {
    case "healthy":
      return (
        <span data-slot="settings-status-indicator" data-tone="healthy">
          <span data-slot="provider-status-dot" aria-hidden="true" />
          <T>Healthy</T>
        </span>
      );
    case "degraded":
      return (
        <span data-slot="settings-status-indicator" data-tone="warning">
          <span data-slot="provider-status-dot" aria-hidden="true" />
          <T>Degraded</T>
        </span>
      );
    case "offline":
      return (
        <span data-slot="settings-status-indicator" data-tone="error">
          <span data-slot="provider-status-dot" aria-hidden="true" />
          <T>Offline</T>
        </span>
      );
  }
}

function resolveProviderModels(
  provider: ModelProviderItem,
  availableModels: ReadonlyArray<ModelOption>,
  localCustomModels: ReadonlyArray<ProviderModelEntry>,
  deletedCustomIds: ReadonlySet<string>,
): ReadonlyArray<ProviderModelEntry> {
  const baseModels: ReadonlyArray<ProviderModelEntry> =
    provider.models !== undefined
      ? provider.models
      : availableModels
          .filter((option) => {
            const target = option.providerName.toLowerCase();
            return target === provider.id.toLowerCase() || target === provider.name.toLowerCase();
          })
          .map((option) => ({
            id: option.id,
            name: option.label,
            visible: true,
          }));
  const filteredBase =
    deletedCustomIds.size > 0
      ? baseModels.filter((entry) => !deletedCustomIds.has(entry.id))
      : baseModels;
  if (localCustomModels.length === 0) return filteredBase;
  const existingIds = new Set(filteredBase.map((entry) => entry.id));
  const extra = localCustomModels.filter(
    (entry) => !existingIds.has(entry.id) && !deletedCustomIds.has(entry.id),
  );
  return extra.length > 0 ? [...filteredBase, ...extra] : filteredBase;
}

function matchesSearchQuery(
  entry: ProviderModelEntry,
  providerName: string,
  normalizedQuery: string,
): boolean {
  if (!normalizedQuery) return true;
  return (
    entry.name.toLowerCase().includes(normalizedQuery) ||
    entry.id.toLowerCase().includes(normalizedQuery) ||
    providerName.toLowerCase().includes(normalizedQuery)
  );
}

function DefaultModel({
  models,
  onChangeDefaultModel,
}: Pick<ProvidersModelsSectionProps, "models" | "onChangeDefaultModel">) {
  const gt = useGT();
  const selectedModel = models.availableModels.find((model) => model.id === models.defaultModelId);
  return models.availableModels.length > 0 ? (
    <Select
      value={models.defaultModelId}
      disabled={!onChangeDefaultModel}
      onValueChange={(value) => {
        if (typeof value === "string") onChangeDefaultModel?.(value);
      }}
    >
      <SelectTrigger size="sm" data-slot="settings-select-trigger" aria-label={gt("Default model")}>
        <SelectValue>{selectedModel ? selectedModel.label : <T>Select model</T>}</SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {models.availableModels.map((option) => (
          <SelectItem key={option.id} value={option.id}>
            <T>
              <Var>{option.label}</Var> (<Var>{option.providerName}</Var>)
            </T>
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  ) : (
    <span data-slot="settings-mono-value">
      <T>Unavailable</T>
    </span>
  );
}

function FallbackModel({
  models,
  onChangeFallbackModel,
}: Pick<ProvidersModelsSectionProps, "models" | "onChangeFallbackModel">) {
  const gt = useGT();
  const selectedModel = models.fallbackModelId
    ? models.availableModels.find((model) => model.id === models.fallbackModelId)
    : null;
  const selectValue = models.fallbackModelId ?? NO_FALLBACK_VALUE;
  return (
    <Select
      value={selectValue}
      disabled={!onChangeFallbackModel || models.availableModels.length === 0}
      onValueChange={(value) => {
        if (typeof value !== "string") return;
        onChangeFallbackModel?.(value === NO_FALLBACK_VALUE ? null : value);
      }}
    >
      <SelectTrigger
        size="sm"
        data-slot="settings-select-trigger"
        aria-label={gt("Fallback model")}
      >
        <SelectValue>{selectedModel ? selectedModel.label : <T>None</T>}</SelectValue>
      </SelectTrigger>
      <SelectPopup>
        <SelectItem value={NO_FALLBACK_VALUE}>
          <T>None</T>
        </SelectItem>
        {models.availableModels.map((option) => (
          <SelectItem key={option.id} value={option.id}>
            <T>
              <Var>{option.label}</Var> (<Var>{option.providerName}</Var>)
            </T>
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function ModelDefaults({
  models,
  onChangeReasoningEffort,
  onChangeDefaultModel,
  onChangeFallbackModel,
  onChangeIdleCompaction,
  onToggleProviderUpdateChecks,
}: ProvidersModelsSectionProps) {
  const gt = useGT();
  const updateChecksId = useId();
  /* oxlint-disable exodus/no-untranslated-copy -- reasoning effort labels remain canonical English */
  const effortItems: ReadonlyArray<SegmentedControlItem<ReasoningEffortLevel>> = [
    { id: "low", label: "Low" },
    { id: "medium", label: "Medium" },
    { id: "high", label: "High" },
    { id: "xhigh", label: "Extra High" },
  ];
  /* oxlint-enable exodus/no-untranslated-copy */

  const showFallback = models.fallbackModelId !== undefined || onChangeFallbackModel !== undefined;
  const showIdleCompaction =
    models.idleCompaction !== undefined || onChangeIdleCompaction !== undefined;
  const showUpdateChecks =
    models.enableProviderUpdateChecks !== undefined || onToggleProviderUpdateChecks !== undefined;

  const idleCompactionLabel = (mode: IdleCompactionPreference) => {
    switch (mode) {
      case "onReturn":
        return gt("When you return");
      case "beforeCacheExpires":
        return gt("Before cache expires");
      case "off":
        return gt("Never");
    }
  };
  const currentCompaction = models.idleCompaction ?? "onReturn";

  return (
    <FormSection title={<T>Defaults</T>}>
      <InsetGroup>
        <FormRow
          label={<T>Default model</T>}
          description={<T>Used for new conversations when a bot has no override.</T>}
          control={<DefaultModel models={models} onChangeDefaultModel={onChangeDefaultModel} />}
        />
        {showFallback ? (
          <FormRow
            label={<T>Fallback model</T>}
            description={<T>Used automatically if the primary model is temporarily unavailable.</T>}
            control={
              <FallbackModel models={models} onChangeFallbackModel={onChangeFallbackModel} />
            }
          />
        ) : null}
        <FormRow
          label={<T>Reasoning effort</T>}
          description={<T>Default thinking depth for models that support it.</T>}
          control={
            onChangeReasoningEffort ? (
              <SegmentedControl
                ariaLabel={gt("Reasoning effort")}
                items={effortItems}
                value={models.reasoningEffort}
                onValueChange={onChangeReasoningEffort}
              />
            ) : (
              effortItems.find((item) => item.id === models.reasoningEffort)?.label
            )
          }
        />
        {showIdleCompaction ? (
          <FormRow
            label={<T>Idle context compaction</T>}
            description={<T>Automatically compact long idle sessions to keep context fresh.</T>}
            control={
              <Select
                value={currentCompaction}
                disabled={!onChangeIdleCompaction}
                onValueChange={(value) => {
                  if (value === "onReturn" || value === "beforeCacheExpires" || value === "off") {
                    onChangeIdleCompaction?.(value);
                  }
                }}
              >
                <SelectTrigger
                  size="sm"
                  data-slot="settings-select-trigger"
                  aria-label={gt("Idle context compaction")}
                >
                  <SelectValue>{idleCompactionLabel(currentCompaction)}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="onReturn">
                    <T>When you return</T>
                  </SelectItem>
                  <SelectItem value="beforeCacheExpires">
                    <T>Before cache expires</T>
                  </SelectItem>
                  <SelectItem value="off">
                    <T>Never</T>
                  </SelectItem>
                </SelectPopup>
              </Select>
            }
          />
        ) : null}
        {showUpdateChecks ? (
          <FormRow
            label={<T>Check for provider runtime updates</T>}
            description={<T>Periodically check whether a newer Pi runtime version is available.</T>}
            htmlFor={updateChecksId}
            control={
              <Switch
                id={updateChecksId}
                disabled={!onToggleProviderUpdateChecks}
                checked={models.enableProviderUpdateChecks ?? true}
                onCheckedChange={onToggleProviderUpdateChecks}
              />
            }
          />
        ) : null}
      </InsetGroup>
    </FormSection>
  );
}

export function ProvidersModelsSection(props: ProvidersModelsSectionProps) {
  const gt = useGT();
  const {
    models,
    providerDirectory,
    providerAuth,
    initialExpandedProviderId,
    onRefreshRuntime,
    onConfigureProvider,
    onChangeDefaultModel,
    onToggleModelVisibility,
    onToggleModelFavorite,
    onAddCustomModel,
    onDeleteCustomModel,
  } = props;

  const directoryItems = providerDirectory ?? models.providerDirectory;
  const hasDirectory = directoryItems !== undefined && directoryItems.length > 0;
  const runtimeInstanceId = models.providers[0]?.id ?? "pi";

  const [searchQuery, setSearchQuery] = useState("");
  const [expandedProviders, setExpandedProviders] = useState<ReadonlyArray<string>>(() => {
    const firstConnected = models.providers.find((provider) => provider.status === "connected");
    const initial = firstConnected ?? models.providers[0];
    return initial ? [initial.id] : [];
  });
  const [localVisibility, setLocalVisibility] = useState<Readonly<Record<string, boolean>>>({});
  const [localFavorites, setLocalFavorites] = useState<Readonly<Record<string, boolean>>>({});
  const [localCustomModels, setLocalCustomModels] = useState<
    Readonly<Record<string, ReadonlyArray<ProviderModelEntry>>>
  >({});
  const [deletedCustomIds, setDeletedCustomIds] = useState<ReadonlySet<string>>(() => new Set());

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const hasSearchFilter = normalizedQuery.length > 0;

  const providerEntries = models.providers.map((provider) => {
    const providerModels = resolveProviderModels(
      provider,
      models.availableModels,
      localCustomModels[provider.id] ?? [],
      deletedCustomIds,
    );
    const filteredModels = providerModels.filter((entry) =>
      matchesSearchQuery(entry, provider.name, normalizedQuery),
    );
    return { provider, providerModels, filteredModels };
  });

  const visibleProviders = hasSearchFilter
    ? providerEntries.filter(
        ({ provider, filteredModels }) =>
          filteredModels.length > 0 || provider.name.toLowerCase().includes(normalizedQuery),
      )
    : providerEntries;

  const toggleProviderExpanded = (providerId: string) => {
    setExpandedProviders((current) =>
      current.includes(providerId)
        ? current.filter((id) => id !== providerId)
        : [...current, providerId],
    );
  };

  const handleToggleVisibility = (modelId: string, visible: boolean) => {
    if (!onToggleModelVisibility) {
      setLocalVisibility((current) => ({ ...current, [modelId]: visible }));
    }
    onToggleModelVisibility?.(modelId, visible);
  };

  const handleToggleFavorite = (modelId: string, currentFavorite: boolean) => {
    if (!onToggleModelFavorite) {
      setLocalFavorites((current) => ({ ...current, [modelId]: !currentFavorite }));
    }
    onToggleModelFavorite?.(modelId);
  };

  const handleAddCustomModel = (providerId: string, slug: string) => {
    if (!onAddCustomModel) {
      setLocalCustomModels((current) => {
        const existing = current[providerId] ?? [];
        if (existing.some((entry) => entry.id === slug)) return current;
        return {
          ...current,
          [providerId]: [
            ...existing,
            {
              id: slug,
              name: slug,
              visible: true,
              isCustom: true,
            },
          ],
        };
      });
    }
    onAddCustomModel?.(providerId, slug);
  };

  const handleDeleteCustomModel = (providerId: string, modelId: string) => {
    if (!onDeleteCustomModel) {
      setLocalCustomModels((current) => ({
        ...current,
        [providerId]: (current[providerId] ?? []).filter((entry) => entry.id !== modelId),
      }));
      setDeletedCustomIds((current) => {
        const next = new Set(current);
        next.add(modelId);
        return next;
      });
    }
    onDeleteCustomModel?.(providerId, modelId);
  };

  if (hasDirectory) {
    return (
      <>
        <FormSection
          title={<T>Pi runtime</T>}
          description={<T>Connected providers discover available models live through Pi.</T>}
          action={
            onRefreshRuntime || onConfigureProvider ? (
              <div data-slot="provider-runtime-actions">
                {onConfigureProvider ? (
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    onClick={() => onConfigureProvider(runtimeInstanceId)}
                  >
                    <T>Runtime settings</T>
                  </Button>
                ) : null}
                {onRefreshRuntime ? (
                  <Button size="xs" variant="ghost-muted" onClick={onRefreshRuntime}>
                    <ArrowClockwise size={13} weight="regular" aria-hidden="true" />
                    <T>Refresh</T>
                  </Button>
                ) : null}
              </div>
            ) : undefined
          }
        >
          <InsetGroup>
            <FormRow
              label={
                <span data-slot="provider-runtime-lead">
                  <ProviderMark id="pi" size={14} />
                  <span>
                    <T>Pi agent runtime</T>
                  </span>
                </span>
              }
              description={models.runtime.detail ?? models.runtime.sourceLabel}
              control={
                <>
                  {renderRuntimeStatus(models.runtime.status)}
                  <span data-slot="settings-mono-value">{models.runtime.version}</span>
                </>
              }
            />
          </InsetGroup>
        </FormSection>

        <ModelDefaults {...props} />

        <FormSection
          title={<T>Model providers</T>}
          action={
            <ExpandableSearch
              value={searchQuery}
              onValueChange={setSearchQuery}
              ariaLabel={gt("Filter models")}
              placeholder={gt("Filter models")}
            />
          }
        >
          <ProviderAuthDirectory
            items={directoryItems}
            auth={providerAuth}
            mode="settings"
            defaultModelId={models.defaultModelId}
            searchQuery={searchQuery}
            initialExpandedProviderId={initialExpandedProviderId}
            onChangeDefaultModel={onChangeDefaultModel}
            onToggleModelVisibility={onToggleModelVisibility}
            onToggleModelFavorite={onToggleModelFavorite}
            onAddCustomModel={onAddCustomModel}
            onDeleteCustomModel={onDeleteCustomModel}
          />
        </FormSection>
      </>
    );
  }

  return (
    <>
      <FormSection
        title={<T>Pi runtime</T>}
        description={<T>Connected providers discover available models live through Pi.</T>}
        action={
          onRefreshRuntime ? (
            <Button size="xs" variant="ghost-muted" onClick={onRefreshRuntime}>
              <ArrowClockwise size={13} weight="regular" aria-hidden="true" />
              <T>Recheck</T>
            </Button>
          ) : undefined
        }
      >
        <InsetGroup>
          <FormRow
            label={
              <span data-slot="provider-runtime-lead">
                <ProviderMark id="pi" size={14} />
                <span>
                  <T>Pi agent runtime</T>
                </span>
              </span>
            }
            description={models.runtime.detail ?? models.runtime.sourceLabel}
            control={
              <>
                {renderRuntimeStatus(models.runtime.status)}
                <span data-slot="settings-mono-value">{models.runtime.version}</span>
              </>
            }
          />
        </InsetGroup>
      </FormSection>

      <FormSection
        title={<T>Model providers</T>}
        action={
          models.providers.length > 0 ? (
            <ExpandableSearch
              value={searchQuery}
              onValueChange={setSearchQuery}
              ariaLabel={gt("Filter models")}
              placeholder={gt("Filter models")}
            />
          ) : undefined
        }
      >
        <InsetGroup>
          {models.providers.length === 0 ? (
            <FormRow
              label={<T>No model providers configured</T>}
              description={<T>Connect a provider through Pi to select models.</T>}
            />
          ) : visibleProviders.length === 0 ? (
            <FormRow
              label={<T>No matching models</T>}
              description={<T>Try a different model name or clear the search filter.</T>}
              control={
                <Button size="xs" variant="ghost-muted" onClick={() => setSearchQuery("")}>
                  <T>Clear filter</T>
                </Button>
              }
            />
          ) : (
            visibleProviders.map(({ provider, providerModels, filteredModels }) => (
              <ProviderModelsAccordion
                key={provider.id}
                provider={provider}
                providerModels={providerModels}
                filteredModels={filteredModels}
                expanded={
                  hasSearchFilter
                    ? filteredModels.length > 0
                    : expandedProviders.includes(provider.id)
                }
                hasSearchFilter={hasSearchFilter}
                defaultModelId={models.defaultModelId}
                visibilityOverrides={localVisibility}
                favoriteOverrides={localFavorites}
                onToggleExpand={() => toggleProviderExpanded(provider.id)}
                onConfigureProvider={onConfigureProvider}
                onChangeDefaultModel={onChangeDefaultModel}
                onToggleModelVisibility={handleToggleVisibility}
                onToggleModelFavorite={handleToggleFavorite}
                onAddCustomModel={handleAddCustomModel}
                onDeleteCustomModel={handleDeleteCustomModel}
              />
            ))
          )}
        </InsetGroup>
      </FormSection>
      <ModelDefaults {...props} />
    </>
  );
}

import { T, useGT, Var } from "gt-react";
import { useState } from "react";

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
import { ProviderAuthDirectory } from "./providers/ProviderAuthDirectory";
import type { ProviderAuthActions, UpstreamProviderAuthItem } from "./providers/providerAuthModel";
import { ProviderModelsAccordion } from "./providers/ProviderModelsAccordion";
import type {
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
  readonly onChangeReasoningEffort?: (effort: ReasoningEffortLevel) => void;
  readonly onToggleModelVisibility?: ((modelId: string, visible: boolean) => void) | undefined;
  readonly onToggleModelFavorite?: ((modelId: string) => void) | undefined;
  readonly onAddCustomModel?: ((providerId: string, slug: string) => void) | undefined;
}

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
  if (localCustomModels.length === 0) return baseModels;
  const existingIds = new Set(baseModels.map((entry) => entry.id));
  const extra = localCustomModels.filter((entry) => !existingIds.has(entry.id));
  return extra.length > 0 ? [...baseModels, ...extra] : baseModels;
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

function ModelDefaults({
  models,
  onChangeReasoningEffort,
  onChangeDefaultModel,
}: ProvidersModelsSectionProps) {
  const gt = useGT();
  /* oxlint-disable exodus/no-untranslated-copy -- reasoning effort labels remain canonical English */
  const effortItems: ReadonlyArray<SegmentedControlItem<ReasoningEffortLevel>> = [
    { id: "low", label: "Low" },
    { id: "medium", label: "Medium" },
    { id: "high", label: "High" },
    { id: "xhigh", label: "Extra High" },
  ];
  /* oxlint-enable exodus/no-untranslated-copy */

  return (
    <FormSection title={<T>Defaults</T>}>
      <InsetGroup>
        <FormRow
          label={<T>Default model</T>}
          description={<T>Used for new conversations when a bot has no override.</T>}
          control={<DefaultModel models={models} onChangeDefaultModel={onChangeDefaultModel} />}
        />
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

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const hasSearchFilter = normalizedQuery.length > 0;

  const providerEntries = models.providers.map((provider) => {
    const providerModels = resolveProviderModels(
      provider,
      models.availableModels,
      localCustomModels[provider.id] ?? [],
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
              description={models.runtime.detail}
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
            description={models.runtime.detail}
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
              />
            ))
          )}
        </InsetGroup>
      </FormSection>
      <ModelDefaults {...props} />
    </>
  );
}

import { T, useGT, Var } from "gt-react";
import { useState, type ReactNode } from "react";

import { ProviderMark } from "~/ui/brand/ProviderMark";
import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { ArrowClockwise } from "~/ui/icons";
import { ExpandableSearch } from "~/ui/motion/ExpandableSearch";
import { Button } from "~/ui/primitives/button";
import {
  SettingsGroup,
  SettingsSegmentedRow,
  SettingsSelect,
  SettingsSelectRow,
  SettingsSwitchRow,
} from "./fields/SettingsFields";
import { providerModelKey } from "./providers/providerAuthModel";
import { ProviderAuthDirectory } from "./providers/ProviderAuthDirectory";
import { ProviderModelsAccordion, StatusIndicator } from "./providers/ProviderModelsAccordion";
import type {
  ModelOption,
  ModelProviderItem,
  ModelsSettingsData,
  ProviderModelEntry,
  ReasoningEffortLevel,
  RuntimeHealthStatus,
  SettingsSurfaceProps,
} from "./settingsTypes";
import "./settings.css";

const NO_FALLBACK_VALUE = "__none__";
const EFFORT_ITEMS = [
  ["low", "Low"],
  ["medium", "Medium"],
  ["high", "High"],
  ["xhigh", "Extra High"],
] as const satisfies ReadonlyArray<readonly [ReasoningEffortLevel, string]>;

const RUNTIME_STATUS: Record<
  RuntimeHealthStatus,
  { readonly tone: "healthy" | "warning" | "error"; readonly label: ReactNode }
> = {
  healthy: { tone: "healthy", label: <T>Healthy</T> },
  degraded: { tone: "warning", label: <T>Degraded</T> },
  offline: { tone: "error", label: <T>Offline</T> },
};

function resolveProviderModels(
  provider: ModelProviderItem,
  availableModels: ReadonlyArray<ModelOption>,
  localCustom: ReadonlyArray<ProviderModelEntry>,
  deletedCustom: ReadonlySet<string>,
): ReadonlyArray<ProviderModelEntry> {
  const base =
    provider.models ??
    availableModels
      .filter((o) => {
        const target = o.providerName.toLowerCase();
        return target === provider.id.toLowerCase() || target === provider.name.toLowerCase();
      })
      .map((o) => ({ id: o.id, instanceId: o.instanceId, name: o.label, visible: true }));
  const filtered = deletedCustom.size > 0 ? base.filter((e) => !deletedCustom.has(e.id)) : base;
  if (localCustom.length === 0) return filtered;
  const ids = new Set(filtered.map((e) => e.id));
  const extra = localCustom.filter((e) => !ids.has(e.id) && !deletedCustom.has(e.id));
  return extra.length > 0 ? [...filtered, ...extra] : filtered;
}

type PanelProps = Pick<
  SettingsSurfaceProps,
  | "models"
  | "providerDirectory"
  | "providerAuth"
  | "initialExpandedProviderId"
  | "onRefreshRuntime"
  | "onConfigureProvider"
  | "onChangeDefaultModel"
  | "onChangeFallbackModel"
  | "onChangeReasoningEffort"
  | "onChangeIdleCompaction"
  | "onToggleProviderUpdateChecks"
  | "onToggleModelVisibility"
  | "onToggleModelFavorite"
  | "onAddCustomModel"
  | "onDeleteCustomModel"
>;

export function ProvidersModelsSection(p: PanelProps) {
  const { models, providerAuth, onChangeDefaultModel, onAddCustomModel, onDeleteCustomModel } = p;
  const gt = useGT();
  const directoryItems = p.providerDirectory ?? models.providerDirectory;
  const hasDirectory = directoryItems !== undefined && directoryItems.length > 0;
  const runtimeInstanceId = models.providers[0]?.id ?? "pi";

  const [searchQuery, setSearchQuery] = useState("");
  const [expandedProviders, setExpandedProviders] = useState<ReadonlyArray<string>>(() => {
    const initial = models.providers.find((x) => x.status === "connected") ?? models.providers[0];
    return initial ? [initial.id] : [];
  });
  const [localCustomModels, setLocalCustomModels] = useState<
    Readonly<Record<string, ReadonlyArray<ProviderModelEntry>>>
  >({});
  const [deletedCustomIds, setDeletedCustomIds] = useState<ReadonlySet<string>>(() => new Set());

  const modelOptions = models.availableModels.map((option) => ({
    value: providerModelKey(option),
    label: (
      <T>
        <Var>{option.label}</Var> (<Var>{option.providerName}</Var>)
      </T>
    ),
  }));
  const defaultModelKey = providerModelKey({
    id: models.defaultModelId,
    instanceId: models.defaultInstanceId,
  });
  const fallbackKey = models.fallbackModelId
    ? providerModelKey({ id: models.fallbackModelId, instanceId: models.fallbackInstanceId })
    : NO_FALLBACK_VALUE;
  const optionByKey = (key: string) =>
    models.availableModels.find((m) => providerModelKey(m) === key);
  const selectedDefault = optionByKey(defaultModelKey);
  const selectedFallback = optionByKey(fallbackKey);

  const q = searchQuery.trim().toLowerCase();
  const hasSearchFilter = q.length > 0;
  const entries = models.providers.map((provider) => {
    const providerModels = resolveProviderModels(
      provider,
      models.availableModels,
      localCustomModels[provider.id] ?? [],
      deletedCustomIds,
    );
    const filteredModels = providerModels.filter(
      (e) => !q || [e.name, e.id, provider.name].some((s) => s.toLowerCase().includes(q)),
    );
    return { provider, providerModels, filteredModels };
  });
  const visible = hasSearchFilter
    ? entries.filter(
        ({ provider, filteredModels }) =>
          filteredModels.length > 0 || provider.name.toLowerCase().includes(q),
      )
    : entries;

  const configureRuntime =
    hasDirectory && p.onConfigureProvider
      ? () => p.onConfigureProvider!(runtimeInstanceId)
      : undefined;
  const runtimeStatus = RUNTIME_STATUS[models.runtime.status];

  return (
    <>
      <SettingsGroup title={<T>Defaults</T>}>
        <FormRow
          label={<T>Default model</T>}
          description={<T>Used to generate titles and Git text unless overridden.</T>}
          control={
            models.availableModels.length > 0 ? (
              <SettingsSelect
                ariaLabel={gt("Default model")}
                value={defaultModelKey}
                disabled={!onChangeDefaultModel}
                selectedLabel={selectedDefault ? selectedDefault.label : <T>Select model</T>}
                options={modelOptions}
                onValueChange={(value) => {
                  const option = optionByKey(value);
                  if (option) onChangeDefaultModel?.(option);
                }}
              />
            ) : (
              <span data-slot="settings-mono-value">
                <T>Unavailable</T>
              </span>
            )
          }
        />
        {models.fallbackModelId !== undefined || p.onChangeFallbackModel !== undefined ? (
          <FormRow
            label={<T>Fallback model</T>}
            description={
              <T>For new project threads when the project default has reached a usage limit.</T>
            }
            control={
              <SettingsSelect
                ariaLabel={gt("Fallback model")}
                value={fallbackKey}
                disabled={
                  !p.onChangeFallbackModel ||
                  (models.availableModels.length === 0 && !models.fallbackModelId)
                }
                selectedLabel={
                  selectedFallback?.label ??
                  (models.fallbackModelId ? <T>Unavailable</T> : <T>None</T>)
                }
                options={[{ value: NO_FALLBACK_VALUE, label: <T>None</T> }, ...modelOptions]}
                onValueChange={(value) => {
                  const option = value === NO_FALLBACK_VALUE ? null : optionByKey(value);
                  if (option !== undefined) p.onChangeFallbackModel?.(option);
                }}
              />
            }
          />
        ) : null}
        {p.onChangeReasoningEffort ? (
          <SettingsSegmentedRow
            label={<T>Reasoning effort</T>}
            ariaLabel={gt("Reasoning effort")}
            description={<T>Default thinking depth for models that support it.</T>}
            items={EFFORT_ITEMS}
            value={models.reasoningEffort}
            onValueChange={p.onChangeReasoningEffort}
          />
        ) : (
          <FormRow
            label={<T>Reasoning effort</T>}
            description={<T>Default thinking depth for models that support it.</T>}
            control={EFFORT_ITEMS.find(([id]) => id === models.reasoningEffort)?.[1]}
          />
        )}
        {models.idleCompaction !== undefined || p.onChangeIdleCompaction !== undefined ? (
          <SettingsSelectRow<NonNullable<ModelsSettingsData["idleCompaction"]>>
            label={<T>Idle context compaction</T>}
            ariaLabel={gt("Idle context compaction")}
            description={<T>Automatically compact long idle sessions to keep context fresh.</T>}
            value={models.idleCompaction ?? "onReturn"}
            disabled={!p.onChangeIdleCompaction}
            selectedLabel={
              models.idleCompaction === "beforeCacheExpires"
                ? gt("Before cache expires")
                : models.idleCompaction === "off"
                  ? gt("Never")
                  : gt("When you return")
            }
            options={[
              ["onReturn", <T key="onReturn">When you return</T>],
              ["beforeCacheExpires", <T key="beforeCacheExpires">Before cache expires</T>],
              ["off", <T key="off">Never</T>],
            ]}
            onValueChange={(v) => p.onChangeIdleCompaction?.(v)}
          />
        ) : null}
        {models.enableProviderUpdateChecks !== undefined ||
        p.onToggleProviderUpdateChecks !== undefined ? (
          <SettingsSwitchRow
            label={<T>Check for provider runtime updates</T>}
            description={<T>Periodically check whether a newer Pi runtime version is available.</T>}
            disabled={!p.onToggleProviderUpdateChecks}
            checked={models.enableProviderUpdateChecks ?? true}
            onCheckedChange={(checked) => p.onToggleProviderUpdateChecks?.(checked)}
          />
        ) : null}
      </SettingsGroup>

      <SettingsGroup
        title={<T>Pi runtime</T>}
        description={<T>Connected providers discover available models live through Pi.</T>}
        action={
          p.onRefreshRuntime || configureRuntime ? (
            <div
              className="inline-flex min-w-0 flex-none items-center gap-2"
              data-slot="provider-runtime-actions"
            >
              {configureRuntime ? (
                <Button size="xs" variant="ghost-muted" onClick={configureRuntime}>
                  <T>Runtime settings</T>
                </Button>
              ) : null}
              {p.onRefreshRuntime ? (
                <Button size="xs" variant="ghost-muted" onClick={p.onRefreshRuntime}>
                  <ArrowClockwise size={13} weight="regular" aria-hidden="true" />
                  {hasDirectory ? <T>Refresh</T> : <T>Recheck</T>}
                </Button>
              ) : null}
            </div>
          ) : undefined
        }
      >
        <FormRow
          label={
            <span
              className="inline-flex min-w-0 items-center gap-2"
              data-slot="provider-runtime-lead"
            >
              <ProviderMark id="pi" size={14} />
              <span>
                <T>Pi agent runtime</T>
              </span>
            </span>
          }
          description={models.runtime.detail ?? models.runtime.sourceLabel}
          control={
            <>
              <StatusIndicator tone={runtimeStatus.tone} label={runtimeStatus.label} />
              <span data-slot="settings-mono-value">{models.runtime.version}</span>
            </>
          }
        />
      </SettingsGroup>

      <FormSection
        title={<T>Model providers</T>}
        action={
          hasDirectory || models.providers.length > 0 ? (
            <ExpandableSearch
              value={searchQuery}
              onValueChange={setSearchQuery}
              ariaLabel={gt("Filter models")}
              placeholder={gt("Filter models")}
            />
          ) : undefined
        }
      >
        {hasDirectory ? (
          <ProviderAuthDirectory
            items={directoryItems}
            auth={providerAuth}
            mode="settings"
            defaultModelKey={defaultModelKey}
            searchQuery={searchQuery}
            initialExpandedProviderId={p.initialExpandedProviderId}
            onChangeDefaultModel={onChangeDefaultModel}
            onToggleModelVisibility={p.onToggleModelVisibility}
            onToggleModelFavorite={p.onToggleModelFavorite}
            onAddCustomModel={onAddCustomModel}
            onDeleteCustomModel={onDeleteCustomModel}
          />
        ) : (
          <InsetGroup>
            {models.providers.length === 0 || visible.length === 0 ? (
              <FormRow
                label={
                  models.providers.length === 0 ? (
                    <T>No model providers configured</T>
                  ) : (
                    <T>No matching models</T>
                  )
                }
                description={
                  models.providers.length === 0 ? (
                    <T>Connect a provider through Pi to select models.</T>
                  ) : (
                    <T>Try a different model name or clear the search filter.</T>
                  )
                }
                control={
                  visible.length === 0 && models.providers.length > 0 ? (
                    <Button size="xs" variant="ghost-muted" onClick={() => setSearchQuery("")}>
                      <T>Clear filter</T>
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              visible.map(({ provider, providerModels, filteredModels }) => (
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
                  defaultModelKey={defaultModelKey}
                  onToggleExpand={() =>
                    setExpandedProviders((c) =>
                      c.includes(provider.id)
                        ? c.filter((id) => id !== provider.id)
                        : [...c, provider.id],
                    )
                  }
                  onConfigureProvider={p.onConfigureProvider}
                  onChangeDefaultModel={onChangeDefaultModel}
                  onToggleModelVisibility={p.onToggleModelVisibility}
                  onToggleModelFavorite={p.onToggleModelFavorite}
                  onAddCustomModel={(providerId, slug) => {
                    if (onAddCustomModel) return onAddCustomModel(providerId, slug);
                    setLocalCustomModels((cur) => {
                      const existing = cur[providerId] ?? [];
                      return existing.some((e) => e.id === slug)
                        ? cur
                        : {
                            ...cur,
                            [providerId]: [
                              ...existing,
                              { id: slug, name: slug, visible: true, isCustom: true },
                            ],
                          };
                    });
                  }}
                  onDeleteCustomModel={(providerId, modelId) => {
                    if (onDeleteCustomModel) return onDeleteCustomModel(providerId, modelId);
                    setLocalCustomModels((c) => ({
                      ...c,
                      [providerId]: (c[providerId] ?? []).filter((e) => e.id !== modelId),
                    }));
                    setDeletedCustomIds((c) => new Set(c).add(modelId));
                  }}
                />
              ))
            )}
          </InsetGroup>
        )}
      </FormSection>
    </>
  );
}

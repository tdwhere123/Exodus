import { T, useGT } from "gt-react";
import { useState, type ReactNode } from "react";

import { ProviderMark, resolveProviderMarkId } from "~/ui/brand/ProviderMark";
import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { ArrowClockwise } from "~/ui/icons";
import { SettingsJumpTarget } from "./navigation/SettingsJumpTarget";
import { ExpandableSearch } from "~/ui/motion/ExpandableSearch";
import { Button } from "~/ui/primitives/button";
import {
  SettingsGroup,
  SettingsSelect,
  SettingsSelectRow,
  SettingsSwitchRow,
} from "./fields/SettingsFields";
import { ModelPreferenceSelect } from "./providers/ModelCatalog";
import { providerModelKey, providerSearch } from "./providers/providerAuthModel";
import { ProviderAuthDirectory } from "./providers/ProviderAuthDirectory";
import {
  ProviderModelsAccordion,
  StatusIndicator,
  useProviderDisclosures,
} from "./providers/ProviderModelsAccordion";
import type { SettingsSurfaceProps } from "./settingsSurfaceProps";
import type {
  ModelOption,
  ModelProviderItem,
  ModelsSettingsData,
  ProviderModelEntry,
  ModelPreferenceSlot,
  RuntimeHealthStatus,
} from "./settingsTypes";
import "./settings.css";

const NO_FALLBACK_VALUE = "__none__";
const MODEL_DEFAULT = "";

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
): ReadonlyArray<ProviderModelEntry> {
  return (
    provider.models ??
    availableModels
      .filter((o) => {
        if (o.instanceId) return o.instanceId === provider.id;
        const target = o.providerName.toLowerCase();
        return target === provider.id.toLowerCase() || target === provider.name.toLowerCase();
      })
      .map((o) => ({ id: o.id, instanceId: o.instanceId, name: o.label, visible: true }))
  );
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

function ModelLabel({ model }: { model: ModelOption }) {
  return (
    <span className="inline-flex max-w-40 items-center gap-2 align-middle">
      <ProviderMark id={resolveProviderMarkId(model.id, "custom")} size={15} />
      <span className="truncate">{model.label}</span>
    </span>
  );
}

export function ProvidersModelsSection(p: PanelProps) {
  const { models, providerAuth, onChangeDefaultModel, onAddCustomModel, onDeleteCustomModel } = p;
  const gt = useGT();
  const directoryItems = p.providerDirectory ?? models.providerDirectory;
  const hasDirectory = directoryItems !== undefined && directoryItems.length > 0;
  const runtimeInstanceId = models.providers[0]?.id ?? "pi";

  const [searchQuery, setSearchQuery] = useState("");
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
  const unavailableDefault =
    !selectedDefault && models.defaultModelId
      ? gt("Saved model unavailable: {model}", { model: models.defaultModelId })
      : undefined;

  const thinkingSelect = (
    slot: ModelPreferenceSlot,
    model: ModelOption | undefined,
    saved: string | undefined,
  ) => {
    const choices = model?.thinkingChoices;
    if (!model || !choices?.length) return null;
    const title =
      slot === "textGenerationModelSelection"
        ? gt("Title and Git reasoning")
        : gt("Fallback reasoning");
    const unavailable = saved !== undefined && !choices.some((choice) => choice.id === saved);
    return (
      <SettingsSelect<string>
        size="xs"
        triggerSlot="model-effort"
        key={slot + providerModelKey(model)}
        ariaLabel={title}
        value={saved ?? MODEL_DEFAULT}
        disabled={!p.onChangeReasoningEffort}
        options={[
          { value: MODEL_DEFAULT, label: gt("Model default") },
          ...(unavailable ? [{ value: saved, label: gt("Unavailable"), disabled: true }] : []),
          ...choices.map((c) => ({ value: c.id, label: c.label })),
        ]}
        onValueChange={(value) => p.onChangeReasoningEffort?.(slot, model, value || null)}
      />
    );
  };

  const q = searchQuery.trim().toLowerCase();
  const hasSearchFilter = q.length > 0;
  const matchesQuery = providerSearch(q);
  const disclosure = useProviderDisclosures(
    q,
    models.providers.find((provider) => provider.status === "connected")?.id ??
      models.providers[0]?.id,
    "multiple",
  );
  const entries = models.providers.map((provider) => {
    const providerModels = resolveProviderModels(provider, models.availableModels);
    const filteredModels = providerModels.filter((e) =>
      matchesQuery(e.name, e.id, provider.name, provider.id),
    );
    return { provider, providerModels, filteredModels };
  });
  const visible = hasSearchFilter
    ? entries.filter(
        ({ provider, filteredModels }) =>
          filteredModels.length > 0 || matchesQuery(provider.name, provider.id),
      )
    : entries;

  const configureRuntime =
    hasDirectory && p.onConfigureProvider
      ? () => p.onConfigureProvider!(runtimeInstanceId)
      : undefined;
  const runtimeStatus = RUNTIME_STATUS[models.runtime.status];

  return (
    <>
      <FormSection
        title={
          <SettingsJumpTarget id="model-providers">
            <T>Model providers</T>
          </SettingsJumpTarget>
        }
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
                  {...disclosure(provider.id, filteredModels.length > 0)}
                  hasSearchFilter={hasSearchFilter}
                  defaultModelKey={defaultModelKey}
                  onConfigureProvider={p.onConfigureProvider}
                  onChangeDefaultModel={onChangeDefaultModel}
                  onToggleModelVisibility={p.onToggleModelVisibility}
                  onToggleModelFavorite={p.onToggleModelFavorite}
                  onAddCustomModel={onAddCustomModel}
                  onDeleteCustomModel={onDeleteCustomModel}
                />
              ))
            )}
          </InsetGroup>
        )}
      </FormSection>
      {models.hostPending ? (
        <p role="status" data-slot="settings-state-description">
          {gt("Waiting for host preferences…")}
        </p>
      ) : (
        <SettingsGroup title={<T>Model preferences</T>}>
          <FormRow
            label={<T>Text generation model</T>}
            description={
              unavailableDefault ?? <T>Generates titles and Git text independently of Bot chats.</T>
            }
            control={
              models.availableModels.length > 0 ? (
                <>
                  <ModelPreferenceSelect
                    models={models.availableModels}
                    ariaLabel={gt("Text generation model")}
                    value={defaultModelKey}
                    disabled={!onChangeDefaultModel}
                    selectedLabel={
                      selectedDefault ? <ModelLabel model={selectedDefault} /> : <T>Select model</T>
                    }
                    onSelect={(model) => onChangeDefaultModel?.(model)}
                  />
                  {thinkingSelect(
                    "textGenerationModelSelection",
                    selectedDefault,
                    models.reasoningEffort,
                  )}
                </>
              ) : (
                <span data-slot="settings-mono-value">
                  <T>Unavailable</T>
                </span>
              )
            }
          />
          {models.fallbackModelId !== undefined || p.onChangeFallbackModel !== undefined ? (
            <FormRow
              label={<T>Project fallback model</T>}
              description={
                models.fallbackModelId && !selectedFallback
                  ? gt("Saved model unavailable: {model}", { model: models.fallbackModelId })
                  : gt(
                      "For new mobile or MCP project threads at the usage limit. Does not switch Bot chats.",
                    )
              }
              control={
                <>
                  <ModelPreferenceSelect
                    models={models.availableModels}
                    ariaLabel={gt("Project fallback model")}
                    value={fallbackKey}
                    disabled={
                      !p.onChangeFallbackModel ||
                      (models.availableModels.length === 0 && !models.fallbackModelId)
                    }
                    selectedLabel={
                      selectedFallback ? (
                        <ModelLabel model={selectedFallback} />
                      ) : models.fallbackModelId ? (
                        <T>Unavailable</T>
                      ) : (
                        <T>None</T>
                      )
                    }
                    clear={{
                      value: NO_FALLBACK_VALUE,
                      onClick: () => p.onChangeFallbackModel?.(null),
                    }}
                    onSelect={(model) => p.onChangeFallbackModel?.(model)}
                  />
                  {thinkingSelect(
                    "fallbackModelSelection",
                    selectedFallback,
                    models.fallbackReasoningEffort,
                  )}
                </>
              }
            />
          ) : null}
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
              label={<T>Check for model catalog updates</T>}
              description={
                <T>Refresh the model catalog when this host has a catalog source configured.</T>
              }
              disabled={!p.onToggleProviderUpdateChecks}
              checked={models.enableProviderUpdateChecks ?? true}
              onCheckedChange={(checked) => p.onToggleProviderUpdateChecks?.(checked)}
            />
          ) : null}
        </SettingsGroup>
      )}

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
    </>
  );
}

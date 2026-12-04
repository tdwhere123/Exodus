import { T, useGT } from "gt-react";
import { useId, useState, type FormEvent } from "react";

import { ProviderMark, resolveProviderMarkId } from "~/ui/brand/ProviderMark";
import { CaretRight, Plus, Star, Trash } from "~/ui/icons";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { Switch } from "~/ui/primitives/switch";
import {
  formatCountValue,
  type ModelProviderItem,
  type ProviderConnectionStatus,
  type ProviderModelEntry,
} from "../settingsTypes";
import "./providers.css";

function resolveProviderMark(provider: ModelProviderItem) {
  const idLower = provider.id.trim().toLowerCase();
  if (idLower === "pi" || idLower.startsWith("pi/")) return "pi" as const;
  return resolveProviderMarkId(`${provider.id} ${provider.name}`);
}

export function renderProviderStatus(status: ProviderConnectionStatus) {
  switch (status) {
    case "connected":
      return (
        <span data-slot="settings-status-indicator" data-tone="healthy">
          <span data-slot="provider-status-dot" aria-hidden="true" />
          <T>Connected</T>
        </span>
      );
    case "needs_auth":
      return (
        <span data-slot="settings-status-indicator" data-tone="warning">
          <span data-slot="provider-status-dot" aria-hidden="true" />
          <T>Needs sign-in</T>
        </span>
      );
    case "error":
      return (
        <span data-slot="settings-status-indicator" data-tone="error">
          <span data-slot="provider-status-dot" aria-hidden="true" />
          <T>Error</T>
        </span>
      );
    case "disconnected":
      return (
        <span data-slot="settings-status-indicator" data-tone="muted">
          <span data-slot="provider-status-dot" aria-hidden="true" />
          <T>Not connected</T>
        </span>
      );
  }
}

function formatCapabilityMeta(entry: ProviderModelEntry, gt: ReturnType<typeof useGT>): string {
  const parts: string[] = [];
  if (entry.effortCount !== undefined && entry.effortCount > 0) {
    parts.push(gt("{count} levels", { count: formatCountValue(entry.effortCount) }));
  }
  if (entry.supportsFastMode) {
    parts.push(gt("Fast mode"));
  }
  return parts.join(" · ");
}

export interface ProviderModelRowProps {
  readonly model: ProviderModelEntry;
  readonly isDefault: boolean;
  readonly isVisible: boolean;
  readonly isFavorite: boolean;
  readonly onChangeDefaultModel?: ((modelId: string) => void) | undefined;
  readonly onToggleVisibility: (visible: boolean) => void;
  readonly onToggleFavorite: () => void;
  readonly onDeleteCustomModel?: (() => void) | undefined;
}

export function ProviderModelRow({
  model,
  isDefault,
  isVisible,
  isFavorite,
  onChangeDefaultModel,
  onToggleVisibility,
  onToggleFavorite,
  onDeleteCustomModel,
}: ProviderModelRowProps) {
  const gt = useGT();
  const capabilityMeta = formatCapabilityMeta(model, gt);

  return (
    <div
      data-slot="provider-model-row"
      data-default-model={isDefault ? "" : undefined}
      data-hidden-model={isVisible ? undefined : ""}
    >
      <div data-slot="provider-model-info">
        <div data-slot="provider-model-title-row">
          <span data-slot="provider-model-name">{model.name}</span>
          {model.badge === "new" ? (
            <Badge size="sm" variant="info">
              <T context="badge on a newly released model">New</T>
            </Badge>
          ) : null}
          {model.isCustom ? (
            <Badge size="sm" variant="secondary">
              <T>Custom</T>
            </Badge>
          ) : null}
        </div>
        {model.contextWindow || capabilityMeta ? (
          <div data-slot="provider-model-meta">
            {model.contextWindow ? (
              <span data-slot="settings-mono-value">{model.contextWindow}</span>
            ) : null}
            {model.contextWindow && capabilityMeta ? <span aria-hidden="true">·</span> : null}
            {capabilityMeta ? <span>{capabilityMeta}</span> : null}
          </div>
        ) : null}
      </div>

      <div data-slot="provider-model-controls">
        <button
          type="button"
          data-slot="provider-model-star"
          data-active={isFavorite ? "" : undefined}
          aria-pressed={isFavorite}
          aria-label={
            isFavorite
              ? gt("Remove {name} from favorites", { name: model.name })
              : gt("Add {name} to favorites", { name: model.name })
          }
          onClick={onToggleFavorite}
        >
          <Star size={14} weight={isFavorite ? "fill" : "regular"} aria-hidden="true" />
        </button>

        {isDefault ? (
          <Badge size="sm" variant="secondary">
            <T>Default</T>
          </Badge>
        ) : onChangeDefaultModel ? (
          <Button size="micro" variant="ghost-muted" onClick={() => onChangeDefaultModel(model.id)}>
            <T>Set default</T>
          </Button>
        ) : null}

        {model.isCustom && onDeleteCustomModel ? (
          <button
            type="button"
            data-slot="provider-model-delete"
            aria-label={gt("Delete custom model {name}", { name: model.name })}
            onClick={onDeleteCustomModel}
          >
            <Trash size={13} weight="regular" aria-hidden="true" />
          </button>
        ) : null}

        <Switch
          size="sm"
          checked={isVisible}
          aria-label={gt("Show {name} in model picker", { name: model.name })}
          onCheckedChange={onToggleVisibility}
        />
      </div>
    </div>
  );
}

export interface ProviderModelsAccordionProps {
  readonly provider: ModelProviderItem;
  readonly providerModels: ReadonlyArray<ProviderModelEntry>;
  readonly filteredModels: ReadonlyArray<ProviderModelEntry>;
  readonly expanded: boolean;
  readonly hasSearchFilter: boolean;
  readonly defaultModelId: string;
  readonly visibilityOverrides: Readonly<Record<string, boolean>>;
  readonly favoriteOverrides: Readonly<Record<string, boolean>>;
  readonly onToggleExpand: () => void;
  readonly onConfigureProvider?: ((providerId: string) => void) | undefined;
  readonly onChangeDefaultModel?: ((modelId: string) => void) | undefined;
  readonly onToggleModelVisibility: (modelId: string, visible: boolean) => void;
  readonly onToggleModelFavorite: (modelId: string, currentFavorite: boolean) => void;
  readonly onAddCustomModel: (providerId: string, slug: string) => void;
  readonly onDeleteCustomModel?: ((providerId: string, modelId: string) => void) | undefined;
}

export function ProviderModelsAccordion({
  provider,
  providerModels,
  filteredModels,
  expanded,
  hasSearchFilter,
  defaultModelId,
  visibilityOverrides,
  favoriteOverrides,
  onToggleExpand,
  onConfigureProvider,
  onChangeDefaultModel,
  onToggleModelVisibility,
  onToggleModelFavorite,
  onAddCustomModel,
  onDeleteCustomModel,
}: ProviderModelsAccordionProps) {
  const gt = useGT();
  const panelId = useId();
  const [addingCustom, setAddingCustom] = useState(false);
  const [customSlug, setCustomSlug] = useState("");

  const totalModelCount =
    provider.models !== undefined || providerModels.length > 0
      ? providerModels.length
      : provider.modelCount;
  const descriptionParts: Array<string> = [];
  if (totalModelCount !== null) {
    descriptionParts.push(gt("{count} models", { count: formatCountValue(totalModelCount) }));
  }
  if (provider.accountLabel) {
    descriptionParts.push(provider.accountLabel);
  }

  const isDisconnected = provider.status === "disconnected" || provider.status === "needs_auth";
  const allowCustomModel =
    provider.status === "connected" ||
    provider.id.toLowerCase().includes("custom") ||
    provider.id.toLowerCase().includes("local");

  const handleSubmitCustomModel = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = customSlug.trim();
    if (!trimmed) return;
    onAddCustomModel(provider.id, trimmed);
    setCustomSlug("");
    setAddingCustom(false);
  };

  return (
    <div data-slot="provider-accordion-item" data-expanded={expanded ? "" : undefined}>
      <div data-slot="provider-accordion-header">
        <button
          type="button"
          data-slot="provider-accordion-trigger"
          aria-expanded={expanded}
          aria-controls={panelId}
          onClick={onToggleExpand}
        >
          <CaretRight
            size={13}
            weight="regular"
            aria-hidden="true"
            data-slot="provider-accordion-caret"
            data-expanded={expanded ? "" : undefined}
          />
          <span
            data-slot="provider-accordion-mark"
            data-muted={isDisconnected ? "" : undefined}
            aria-hidden="true"
          >
            <ProviderMark id={resolveProviderMark(provider)} size={15} />
          </span>
          <span data-slot="provider-accordion-heading">
            <span data-slot="provider-accordion-title-line">
              <span data-slot="form-row-label">{provider.name}</span>
              {provider.authKindLabel ? (
                <span data-slot="provider-auth-badge">{provider.authKindLabel}</span>
              ) : null}
            </span>
            {descriptionParts.length > 0 ? (
              <span data-slot="form-row-description">{descriptionParts.join(" · ")}</span>
            ) : null}
          </span>
        </button>

        <div data-slot="provider-accordion-actions">
          {renderProviderStatus(provider.status)}
          {onConfigureProvider ? (
            <Button
              size="xs"
              variant={isDisconnected ? "secondary" : "ghost-muted"}
              onClick={() => onConfigureProvider(provider.id)}
            >
              {isDisconnected ? <T>Connect</T> : <T>Configure</T>}
            </Button>
          ) : null}
        </div>
      </div>

      <RevealDisclosure open={expanded} id={panelId}>
        <div data-slot="provider-accordion-body">
          {filteredModels.length > 0 ? (
            <div data-slot="provider-model-list">
              {filteredModels.map((entry) => {
                const isVisible = visibilityOverrides[entry.id] ?? entry.visible ?? true;
                const isFavorite = favoriteOverrides[entry.id] ?? entry.favorite ?? false;
                return (
                  <ProviderModelRow
                    key={entry.id}
                    model={entry}
                    isDefault={entry.id === defaultModelId}
                    isVisible={isVisible}
                    isFavorite={isFavorite}
                    onChangeDefaultModel={onChangeDefaultModel}
                    onToggleVisibility={(visible) => onToggleModelVisibility(entry.id, visible)}
                    onToggleFavorite={() => onToggleModelFavorite(entry.id, isFavorite)}
                    onDeleteCustomModel={
                      entry.isCustom && onDeleteCustomModel
                        ? () => onDeleteCustomModel(provider.id, entry.id)
                        : undefined
                    }
                  />
                );
              })}
            </div>
          ) : (
            <p data-slot="provider-model-empty">
              {hasSearchFilter ? (
                <T>No models match the current filter.</T>
              ) : isDisconnected ? (
                <T>Connect this provider to discover available models.</T>
              ) : (
                <T>No models discovered yet.</T>
              )}
            </p>
          )}

          {allowCustomModel ? (
            <div data-slot="provider-custom-model-area">
              {addingCustom ? (
                <form data-slot="provider-custom-model-form" onSubmit={handleSubmitCustomModel}>
                  <Input
                    size="compact"
                    font="mono"
                    value={customSlug}
                    aria-label={gt("Custom model slug")}
                    placeholder={gt("provider/model-slug")}
                    onValueChange={setCustomSlug}
                  />
                  <Button type="submit" size="xs" variant="default" disabled={!customSlug.trim()}>
                    <T>Add</T>
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    onClick={() => {
                      setAddingCustom(false);
                      setCustomSlug("");
                    }}
                  >
                    <T>Cancel</T>
                  </Button>
                </form>
              ) : (
                <Button size="xs" variant="ghost-muted" onClick={() => setAddingCustom(true)}>
                  <Plus size={12} weight="regular" aria-hidden="true" />
                  <T>Add custom model</T>
                </Button>
              )}
            </div>
          ) : null}
        </div>
      </RevealDisclosure>
    </div>
  );
}

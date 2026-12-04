import { T, useGT, Var } from "gt-react";
import { useId, useState, type FormEvent } from "react";

import { ProviderMark } from "~/ui/brand/ProviderMark";
import { CaretRight, Plus } from "~/ui/icons";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { formatCountValue, type ProviderModelEntry } from "../settingsTypes";
import type { ProviderAuthActions, UpstreamProviderAuthItem } from "./providerAuthModel";
import { ProviderInlineSetupTray } from "./ProviderInlineSetupTray";
import { ProviderModelRow, renderProviderStatus } from "./ProviderModelsAccordion";
import "./providers.css";

export interface ProviderAuthDirectoryProps {
  readonly items: ReadonlyArray<UpstreamProviderAuthItem>;
  readonly auth?: ProviderAuthActions | undefined;
  readonly mode?: "settings" | "onboarding" | undefined;
  readonly defaultModelId?: string | undefined;
  readonly searchQuery?: string | undefined;
  readonly onChangeDefaultModel?: ((modelId: string) => void) | undefined;
  readonly onToggleModelVisibility?: ((modelId: string, visible: boolean) => void) | undefined;
  readonly onToggleModelFavorite?: ((modelId: string) => void) | undefined;
  readonly onAddCustomModel?: ((providerId: string, slug: string) => void) | undefined;
  readonly onDeleteCustomModel?: ((providerId: string, modelId: string) => void) | undefined;
  readonly initialExpandedProviderId?: string | null | undefined;
}

function matchesProviderQuery(item: UpstreamProviderAuthItem, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true;
  return (
    item.name.toLowerCase().includes(normalizedQuery) ||
    item.id.toLowerCase().includes(normalizedQuery) ||
    (item.accountLabel?.toLowerCase().includes(normalizedQuery) ?? false) ||
    (item.authKindLabel?.toLowerCase().includes(normalizedQuery) ?? false)
  );
}

function matchesModelQuery(
  entry: ProviderModelEntry,
  item: UpstreamProviderAuthItem,
  normalizedQuery: string,
): boolean {
  if (!normalizedQuery) return true;
  return (
    entry.name.toLowerCase().includes(normalizedQuery) ||
    entry.id.toLowerCase().includes(normalizedQuery) ||
    item.name.toLowerCase().includes(normalizedQuery)
  );
}

function ownsActiveFlow(
  item: UpstreamProviderAuthItem,
  auth: ProviderAuthActions | undefined,
): boolean {
  const flow = auth?.activeFlow;
  if (!flow) return false;
  if (flow.phase !== "starting" && flow.phase !== "waiting" && flow.phase !== "verifying") {
    return false;
  }
  if (flow.providerId === item.id) return true;
  if (flow.methodId !== null) {
    return item.methods.some((method) => method.methodId === flow.methodId);
  }
  return false;
}

interface ProviderDirectoryRowProps {
  readonly item: UpstreamProviderAuthItem;
  readonly filteredModels: ReadonlyArray<ProviderModelEntry>;
  readonly expanded: boolean;
  readonly hasSearchFilter: boolean;
  readonly mode: "settings" | "onboarding";
  readonly auth?: ProviderAuthActions | undefined;
  readonly defaultModelId: string;
  readonly visibilityOverrides: Readonly<Record<string, boolean>>;
  readonly favoriteOverrides: Readonly<Record<string, boolean>>;
  readonly onToggleExpand: () => void;
  readonly onChangeDefaultModel?: ((modelId: string) => void) | undefined;
  readonly onToggleModelVisibility: (modelId: string, visible: boolean) => void;
  readonly onToggleModelFavorite: (modelId: string, currentFavorite: boolean) => void;
  readonly onAddCustomModel?: ((providerId: string, slug: string) => void) | undefined;
  readonly onDeleteCustomModel?: ((providerId: string, modelId: string) => void) | undefined;
}

function ProviderDirectoryRow({
  item,
  filteredModels,
  expanded,
  hasSearchFilter,
  mode,
  auth,
  defaultModelId,
  visibilityOverrides,
  favoriteOverrides,
  onToggleExpand,
  onChangeDefaultModel,
  onToggleModelVisibility,
  onToggleModelFavorite,
  onAddCustomModel,
  onDeleteCustomModel,
}: ProviderDirectoryRowProps) {
  const gt = useGT();
  const panelId = useId();
  const [addingCustom, setAddingCustom] = useState(false);
  const [customSlug, setCustomSlug] = useState("");

  const isDisconnected = !item.connected;
  const showModelsSection = mode === "settings" && (item.models.length > 0 || item.connected);
  const subtitleParts: Array<string> = [];
  if (item.accountLabel) {
    subtitleParts.push(item.accountLabel);
  } else if (item.unavailableReason && item.modelCount === 0) {
    subtitleParts.push(item.unavailableReason);
  }

  const handleSubmitCustomModel = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = customSlug.trim();
    if (!trimmed || !onAddCustomModel) return;
    onAddCustomModel(item.customProviderId ?? item.id, trimmed);
    setCustomSlug("");
    setAddingCustom(false);
  };

  return (
    <div
      data-slot="provider-row"
      data-testid={`provider-row-${item.id}`}
      data-open={expanded ? "" : undefined}
      data-connected={item.connected ? "" : undefined}
    >
      <button
        type="button"
        data-slot="provider-row-trigger"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={onToggleExpand}
      >
        <span
          data-slot="provider-row-mark"
          data-muted={isDisconnected ? "" : undefined}
          aria-hidden="true"
        >
          <ProviderMark id={item.markId} size={16} />
        </span>

        <span data-slot="provider-row-heading">
          <span data-slot="provider-row-title-line">
            <span data-slot="provider-row-title">
              {item.id === "custom-endpoint" ? (
                <T>Custom OpenAI-compatible endpoint</T>
              ) : item.id === "other" ? (
                <T>Other Pi provider</T>
              ) : (
                item.name
              )}
            </span>
            {item.authKindLabel ? (
              <span data-slot="provider-auth-badge">{item.authKindLabel}</span>
            ) : null}
          </span>
          {subtitleParts.length > 0 && !(expanded && item.connected && auth) ? (
            <span data-slot="provider-row-subtitle">{subtitleParts.join(" · ")}</span>
          ) : null}
        </span>

        <span data-slot="provider-row-right">
          {item.modelCount > 0 ? (
            <span data-slot="provider-row-count">
              <T>
                <Var>{formatCountValue(item.modelCount)}</Var> models
              </T>
            </span>
          ) : null}
          {renderProviderStatus(item.status)}
          <span data-slot="provider-row-cue">
            {expanded ? (
              <T>Close</T>
            ) : auth?.catalogUnavailable ? (
              <T>View</T>
            ) : item.connected ? (
              <T>Manage</T>
            ) : (
              <T>Connect</T>
            )}
          </span>
        </span>
      </button>

      <RevealDisclosure open={expanded} id={panelId}>
        <div data-slot="provider-row-body">
          {auth && (!auth.catalogUnavailable || ownsActiveFlow(item, auth)) ? (
            <ProviderInlineSetupTray provider={item} auth={auth} open={expanded} />
          ) : null}

          {showModelsSection ? (
            <div data-slot="provider-directory-models" data-has-tray={auth ? "" : undefined}>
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
                            ? () => onDeleteCustomModel(item.customProviderId ?? item.id, entry.id)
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
                  ) : (
                    <T>No models discovered yet.</T>
                  )}
                </p>
              )}

              {onAddCustomModel && item.connected ? (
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
                      <Button
                        type="submit"
                        size="xs"
                        variant="default"
                        disabled={!customSlug.trim()}
                      >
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
          ) : null}
        </div>
      </RevealDisclosure>
    </div>
  );
}

export function ProviderAuthDirectory({
  items,
  auth,
  mode = "settings",
  defaultModelId = "",
  searchQuery = "",
  onChangeDefaultModel,
  onToggleModelVisibility,
  onToggleModelFavorite,
  onAddCustomModel,
  onDeleteCustomModel,
  initialExpandedProviderId = null,
}: ProviderAuthDirectoryProps) {
  const [expandedId, setExpandedId] = useState<string | null>(initialExpandedProviderId);
  const [moreOpen, setMoreOpen] = useState(false);
  const [localVisibility, setLocalVisibility] = useState<Readonly<Record<string, boolean>>>({});
  const [localFavorites, setLocalFavorites] = useState<Readonly<Record<string, boolean>>>({});

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const hasSearchFilter = normalizedQuery.length > 0;
  const catalogFailure = auth?.catalogUnavailable ? (
    <p role="alert" data-slot="provider-directory-empty">
      <T>Could not read provider authentication settings.</T>
    </p>
  ) : null;

  const projected = items.map((item) => {
    const filteredModels = item.models.filter((entry) =>
      matchesModelQuery(entry, item, normalizedQuery),
    );
    const providerMatches = matchesProviderQuery(item, normalizedQuery);
    return {
      item,
      filteredModels,
      matchesSearch: providerMatches || filteredModels.length > 0,
    };
  });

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

  const toggleExpand = (providerId: string) => {
    setExpandedId((current) => (current === providerId ? null : providerId));
  };

  const renderRow = (entry: (typeof projected)[number]) => {
    const { item, filteredModels } = entry;
    const flowActive = ownsActiveFlow(item, auth);
    const expanded =
      expandedId === item.id ||
      flowActive ||
      (hasSearchFilter && mode === "settings" && filteredModels.length > 0);
    return (
      <ProviderDirectoryRow
        key={item.id}
        item={item}
        filteredModels={filteredModels}
        expanded={expanded}
        hasSearchFilter={hasSearchFilter}
        mode={mode}
        auth={auth}
        defaultModelId={defaultModelId}
        visibilityOverrides={localVisibility}
        favoriteOverrides={localFavorites}
        onToggleExpand={() => toggleExpand(item.id)}
        onChangeDefaultModel={onChangeDefaultModel}
        onToggleModelVisibility={handleToggleVisibility}
        onToggleModelFavorite={handleToggleFavorite}
        onAddCustomModel={onAddCustomModel}
        onDeleteCustomModel={onDeleteCustomModel}
      />
    );
  };

  if (hasSearchFilter) {
    const matching = projected.filter((entry) => entry.matchesSearch);
    return (
      <div data-slot="provider-directory" data-mode={mode}>
        {catalogFailure}
        {matching.length > 0 ? (
          matching.map(renderRow)
        ) : (
          <p data-slot="provider-directory-empty">
            <T>No matching providers or models.</T>
          </p>
        )}
      </div>
    );
  }

  const mainEntries = projected.filter(({ item }) => item.tier !== "more" || item.connected);
  const moreEntries = projected.filter(({ item }) => item.tier === "more" && !item.connected);

  return (
    <div data-slot="provider-directory" data-mode={mode}>
      {catalogFailure}
      {mainEntries.map(renderRow)}

      {moreEntries.length > 0 ? (
        <div data-slot="provider-directory-more">
          <button
            type="button"
            data-slot="provider-directory-more-toggle"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((current) => !current)}
          >
            <CaretRight
              size={11}
              weight="regular"
              aria-hidden="true"
              data-slot="provider-disclosure-caret"
              data-expanded={moreOpen ? "" : undefined}
            />
            <span>
              <T>
                More providers (<Var>{moreEntries.length}</Var>)
              </T>
            </span>
          </button>

          <RevealDisclosure open={moreOpen}>
            <div data-slot="provider-directory-more-list">{moreEntries.map(renderRow)}</div>
          </RevealDisclosure>
        </div>
      ) : null}
    </div>
  );
}

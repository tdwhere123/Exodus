import { T, useGT } from "gt-react";
import { useId, useState, type FormEvent, type ReactNode } from "react";

import { ProviderMark, resolveProviderMarkId } from "~/ui/brand/ProviderMark";
import { CaretRight, FileText, Plus, Star, Trash } from "~/ui/icons";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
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
import { providerModelKey, type ProviderModelTarget } from "./providerAuthModel";
import { ModelCatalog } from "./ModelCatalog";
import "../settings.css";

const UI_TEXT = "text-(length:--ex-text-ui) leading-(--ex-leading-ui) font-normal text-(--ex-text)";
const MUTED =
  "text-(length:--ex-text-caption) leading-(--ex-leading-caption) text-(--ex-text-muted)";
const ICON_BTN =
  "inline-flex size-6 items-center justify-center rounded-(--ex-radius-control) p-0 text-(--ex-text-muted) transition-[background-color,color,opacity] group-hover/row:opacity-100 hover:bg-(--ex-hover-fill) hover:opacity-100 focus-visible:opacity-100";
const TONE_CLS = {
  healthy: "text-(--ex-diff-add-fg)",
  warning: "text-(--ex-warning-text)",
  error: "text-(--ex-error)",
  muted: "text-(--ex-text-muted)",
} as const;

export const StatusIndicator = ({
  tone,
  label,
}: {
  readonly tone: "healthy" | "warning" | "error" | "muted";
  readonly label: ReactNode;
}) => (
  <span
    className={`inline-flex items-center gap-1.25 text-(length:--ex-text-caption) font-medium ${TONE_CLS[tone]}`}
    data-slot="settings-status-indicator"
    data-tone={tone}
  >
    <span
      className="inline-block size-1.5 flex-none rounded-full bg-current"
      data-slot="provider-status-dot"
      aria-hidden="true"
    />
    {label}
  </span>
);

const STATUS_MAP: Record<
  ProviderConnectionStatus,
  { readonly tone: "healthy" | "warning" | "error" | "muted"; readonly label: ReactNode }
> = {
  connected: { tone: "healthy", label: <T>Connected</T> },
  needs_auth: { tone: "warning", label: <T>Needs sign-in</T> },
  no_models: { tone: "warning", label: <T>No ready models</T> },
  error: { tone: "error", label: <T>Error</T> },
  disconnected: { tone: "muted", label: <T>Not connected</T> },
};

export const renderProviderStatus = (status: ProviderConnectionStatus, compact = false) => (
  <StatusIndicator
    tone={STATUS_MAP[status].tone}
    label={
      compact ? (
        <span className="sr-only">{STATUS_MAP[status].label}</span>
      ) : (
        STATUS_MAP[status].label
      )
    }
  />
);

export const ProviderAuthBadge = ({ label }: { readonly label: string }) => (
  <span
    className="inline-flex h-4.5 flex-none items-center rounded-(--ex-radius-inline) bg-(--ex-well-bg) px-1.5 text-(length:--ex-text-micro) leading-none font-medium whitespace-nowrap text-(--ex-text-muted)"
    data-slot="provider-auth-badge"
  >
    {label}
  </span>
);

type ModelPanelSharedProps = {
  readonly filteredModels: ReadonlyArray<ProviderModelEntry>;
  readonly hasSearchFilter: boolean;
  readonly defaultModelKey: string;
  readonly onChangeDefaultModel?: ((model: ProviderModelTarget) => void) | undefined;
  readonly onToggleModelVisibility?:
    | ((model: ProviderModelTarget, visible: boolean) => void)
    | undefined;
  readonly onToggleModelFavorite?: ((model: ProviderModelTarget) => void) | undefined;
  readonly onAddCustomModel?: ((providerId: string, slug: string) => void) | undefined;
  readonly onDeleteCustomModel?: ((providerId: string, modelId: string) => void) | undefined;
};

export function ProviderModelsPanel({
  providerId,
  filteredModels,
  hasSearchFilter,
  isDisconnected = false,
  allowCustomModel,
  defaultModelKey,
  onChangeDefaultModel,
  onToggleModelVisibility,
  onToggleModelFavorite,
  onAddCustomModel,
  onDeleteCustomModel,
}: ModelPanelSharedProps & {
  readonly providerId: string;
  readonly isDisconnected?: boolean;
  readonly allowCustomModel: boolean;
}) {
  const gt = useGT();
  const [adding, setAdding] = useState(false);
  const [slug, setSlug] = useState("");

  return (
    <>
      {filteredModels.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-px">
          <ModelCatalog
            key={hasSearchFilter ? "search" : "directory"}
            models={filteredModels}
            filtered={hasSearchFilter}
            manage
          >
            {(model) => {
              const isDefault = providerModelKey(model) === defaultModelKey;
              const visible = model.visible ?? true;
              const fav = model.favorite ?? false;
              const cap = [
                model.effortCount && model.effortCount > 0
                  ? gt("{count} levels", { count: formatCountValue(model.effortCount) })
                  : null,
                model.supportsFastMode ? gt("Fast mode") : null,
              ]
                .filter(Boolean)
                .join(" · ");

              return (
                <div
                  key={providerModelKey(model)}
                  className="group/row -mx-2 flex min-h-9.5 items-center justify-between gap-3 rounded-(--ex-radius-control) px-2 py-1.5 transition-colors hover:bg-(--ex-hover-fill)"
                  data-slot="provider-model-row"
                  data-default-model={isDefault ? "" : undefined}
                  data-hidden-model={visible ? undefined : ""}
                >
                  <div
                    className={`flex min-w-0 flex-col gap-0.5 transition-opacity ${visible ? "" : "opacity-56"}`}
                    data-slot="provider-model-info"
                  >
                    <div className="inline-flex min-w-0 flex-wrap items-center gap-1.5">
                      <Tooltip>
                        <TooltipTrigger
                          data-slot="provider-model-name"
                          render={
                            <span
                              className={`${UI_TEXT} wrap-anywhere ${isDefault ? "font-medium" : ""}`}
                            />
                          }
                        >
                          {model.name}
                        </TooltipTrigger>
                        <TooltipPopup variant="code">{model.id}</TooltipPopup>
                      </Tooltip>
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
                    {model.contextWindow || cap ? (
                      <div className={`inline-flex flex-wrap items-center gap-1.25 ${MUTED}`}>
                        {model.contextWindow ? (
                          <span data-slot="settings-mono-value">{model.contextWindow}</span>
                        ) : null}
                        {model.contextWindow && cap ? <span aria-hidden="true">·</span> : null}
                        {cap ? <span>{cap}</span> : null}
                      </div>
                    ) : null}
                  </div>

                  <div className="inline-flex flex-none items-center gap-2">
                    <button
                      type="button"
                      className={`${ICON_BTN} opacity-45 hover:text-(--ex-text) data-[active]:opacity-100 data-[active]:text-(--ex-warning-text)`}
                      data-slot="provider-model-star"
                      data-active={fav ? "" : undefined}
                      aria-pressed={fav}
                      aria-label={
                        fav
                          ? gt("Remove {name} from favorites", { name: model.name })
                          : gt("Add {name} to favorites", { name: model.name })
                      }
                      disabled={!onToggleModelFavorite}
                      onClick={() => onToggleModelFavorite?.(model)}
                    >
                      <Star size={14} weight={fav ? "fill" : "regular"} aria-hidden="true" />
                    </button>
                    {isDefault ? (
                      <Badge size="sm" variant="secondary">
                        <T>Text generation</T>
                      </Badge>
                    ) : onChangeDefaultModel ? (
                      <Tooltip>
                        <TooltipTrigger
                          render={<Button size="icon-xs" variant="ghost-muted" />}
                          data-model-text-action=""
                          aria-label={gt("Use {name} for titles and Git text", {
                            name: model.name,
                          })}
                          onClick={() => onChangeDefaultModel(model)}
                        >
                          <FileText aria-hidden="true" />
                        </TooltipTrigger>
                        <TooltipPopup>
                          {gt("Use {name} for titles and Git text", { name: model.name })}
                        </TooltipPopup>
                      </Tooltip>
                    ) : null}
                    {model.isCustom && onDeleteCustomModel ? (
                      <button
                        type="button"
                        className={`${ICON_BTN} opacity-55 hover:text-(--ex-error)`}
                        data-slot="provider-model-delete"
                        aria-label={gt("Delete custom model {name}", { name: model.name })}
                        onClick={() => onDeleteCustomModel(providerId, model.id)}
                      >
                        <Trash size={13} weight="regular" aria-hidden="true" />
                      </button>
                    ) : null}
                    {!model.isCustom ? (
                      <Switch
                        size="sm"
                        checked={visible}
                        aria-label={gt("Show {name} in model picker", { name: model.name })}
                        disabled={!onToggleModelVisibility}
                        onCheckedChange={(v) => onToggleModelVisibility?.(model, v)}
                      />
                    ) : null}
                  </div>
                </div>
              );
            }}
          </ModelCatalog>
        </div>
      ) : (
        <p className={`mt-1.5 mb-1 ${MUTED}`}>
          {hasSearchFilter ? (
            <T>No models match the current filter.</T>
          ) : isDisconnected ? (
            <T>Connect this provider to discover available models.</T>
          ) : (
            <T>No models discovered yet.</T>
          )}
        </p>
      )}

      {allowCustomModel && onAddCustomModel ? (
        <div className="pt-2">
          {adding ? (
            <form
              className="flex items-center gap-2"
              onSubmit={(e: FormEvent<HTMLFormElement>) => {
                e.preventDefault();
                const trimmed = slug.trim();
                if (!trimmed) return;
                onAddCustomModel(providerId, trimmed);
                setSlug("");
                setAdding(false);
              }}
            >
              <Input
                size="compact"
                font="mono"
                value={slug}
                aria-label={gt("Custom model slug")}
                placeholder={gt("provider/model-slug")}
                onValueChange={setSlug}
              />
              <Button type="submit" size="xs" variant="default" disabled={!slug.trim()}>
                <T>Add</T>
              </Button>
              <Button
                size="xs"
                variant="ghost-muted"
                onClick={() => {
                  setAdding(false);
                  setSlug("");
                }}
              >
                <T>Cancel</T>
              </Button>
            </form>
          ) : (
            <Button size="xs" variant="ghost-muted" onClick={() => setAdding(true)}>
              <Plus size={12} weight="regular" aria-hidden="true" />
              <T>Add custom model</T>
            </Button>
          )}
        </div>
      ) : null}
    </>
  );
}

/** Matching providers open by default, but search never overwrites the unfiltered layout. */
export function useProviderDisclosures(
  query: string,
  initialId: string | null | undefined,
  mode: "single" | "multiple",
) {
  const [opened, setOpened] = useState<readonly string[]>(() => (initialId ? [initialId] : []));
  const [manual, setManual] = useState<{
    query: string;
    choices: ReadonlyMap<string, boolean>;
  } | null>(null);
  if (manual && manual.query !== query) setManual(null);

  return (id: string, hasMatches: boolean) => {
    const expanded = query ? (manual?.choices.get(id) ?? hasMatches) : opened.includes(id);
    const onToggleExpand = () => {
      if (query) {
        setManual({ query, choices: new Map(manual?.choices).set(id, !expanded) });
      } else {
        setOpened(
          expanded
            ? opened.filter((entry) => entry !== id)
            : mode === "single"
              ? [id]
              : [...opened, id],
        );
      }
    };
    return { expanded, onToggleExpand };
  };
}

export function ProviderModelsAccordion(
  props: ModelPanelSharedProps & {
    readonly provider: ModelProviderItem;
    readonly providerModels: ReadonlyArray<ProviderModelEntry>;
    readonly expanded: boolean;
    readonly onToggleExpand: () => void;
    readonly onConfigureProvider?: ((providerId: string) => void) | undefined;
  },
) {
  const { provider, providerModels, expanded, onToggleExpand, onConfigureProvider } = props;
  const gt = useGT();
  const panelId = useId();
  const count =
    provider.models !== undefined || providerModels.length > 0
      ? providerModels.length
      : provider.modelCount;
  const desc = [
    count !== null ? gt("{count} models", { count: formatCountValue(count) }) : null,
    provider.accountLabel ?? null,
  ]
    .filter(Boolean)
    .join(" · ");
  const disconnected = provider.status === "disconnected" || provider.status === "needs_auth";
  const lower = provider.id.trim().toLowerCase();
  const markId =
    lower === "pi" || lower.startsWith("pi/")
      ? ("pi" as const)
      : resolveProviderMarkId(`${provider.id} ${provider.name}`);

  return (
    <div className="relative rounded-(--ex-radius-card)" data-expanded={expanded ? "" : undefined}>
      <div
        className="flex min-h-11 items-center justify-between gap-3 py-1"
        data-slot="provider-accordion-header"
      >
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 rounded-(--ex-radius-control) px-1.5 py-1.25 text-start text-(--ex-text) hover:bg-(--ex-hover-fill)"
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
            className={`inline-flex size-5 flex-none items-center justify-center ${disconnected ? "text-(--ex-text-muted)" : "text-(--ex-text)"}`}
            aria-hidden="true"
          >
            <ProviderMark id={markId} size={15} />
          </span>
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <span data-slot="form-row-label">{provider.name}</span>
              {provider.authKindLabel ? <ProviderAuthBadge label={provider.authKindLabel} /> : null}
            </span>
            {desc ? <span data-slot="form-row-description">{desc}</span> : null}
          </span>
        </button>

        <div className="inline-flex flex-none items-center gap-2">
          {renderProviderStatus(provider.status)}
          {onConfigureProvider ? (
            <Button
              size="xs"
              variant={disconnected ? "secondary" : "ghost-muted"}
              onClick={() => onConfigureProvider(provider.id)}
            >
              {disconnected ? <T>Connect</T> : <T>Configure</T>}
            </Button>
          ) : null}
        </div>
      </div>

      <RevealDisclosure open={expanded} id={panelId}>
        <div
          className="mt-0.5 rounded-(--ex-radius-card) bg-(--ex-well-bg) pt-2 pr-3.5 pb-3 pl-6"
          data-slot="provider-accordion-body"
        >
          <ProviderModelsPanel
            {...props}
            providerId={provider.id}
            isDisconnected={disconnected}
            allowCustomModel={
              provider.status === "connected" || lower.includes("custom") || lower.includes("local")
            }
          />
        </div>
      </RevealDisclosure>
    </div>
  );
}

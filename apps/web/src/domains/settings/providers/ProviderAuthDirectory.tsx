import { T, Var } from "gt-react";
import { useId, useState } from "react";

import { ProviderMark } from "~/ui/brand/ProviderMark";
import { CaretRight } from "~/ui/icons";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { formatCountValue, type ProviderModelEntry } from "../settingsTypes";
import type { ProviderAuthActions, UpstreamProviderAuthItem } from "./providerAuthModel";
import { ProviderInlineSetupTray } from "./ProviderInlineSetupTray";
import {
  ProviderAuthBadge,
  ProviderModelsPanel,
  renderProviderStatus,
  useLocalModelOverrides,
} from "./ProviderModelsAccordion";
import "../settings.css";

const EMPTY_MSG_CLS =
  "mx-2.5 my-2 text-(length:--ex-text-caption) leading-(--ex-leading-caption) text-(--ex-text-muted)";

interface ProviderAuthDirectoryProps {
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

function ownsActiveFlow(item: UpstreamProviderAuthItem, auth: ProviderAuthActions | undefined) {
  const flow = auth?.activeFlow;
  if (!flow || !["starting", "waiting", "verifying"].includes(flow.phase)) return false;
  return (
    flow.providerId === item.id ||
    (flow.methodId !== null && item.methods.some((m) => m.methodId === flow.methodId))
  );
}

type ModelOverrides = ReturnType<typeof useLocalModelOverrides>;

function ProviderDirectoryRow({
  item,
  filteredModels,
  expanded,
  hasSearchFilter,
  mode,
  auth,
  defaultModelId,
  overrides,
  dir,
  onToggleExpand,
}: {
  readonly item: UpstreamProviderAuthItem;
  readonly filteredModels: ReadonlyArray<ProviderModelEntry>;
  readonly expanded: boolean;
  readonly hasSearchFilter: boolean;
  readonly mode: "settings" | "onboarding";
  readonly auth?: ProviderAuthActions | undefined;
  readonly defaultModelId: string;
  readonly overrides: ModelOverrides;
  readonly dir: Pick<
    ProviderAuthDirectoryProps,
    "onChangeDefaultModel" | "onAddCustomModel" | "onDeleteCustomModel"
  >;
  readonly onToggleExpand: () => void;
}) {
  const panelId = useId();
  const subtitle =
    item.accountLabel || (item.modelCount === 0 ? item.unavailableReason : undefined);

  return (
    <div
      className="group/prow rounded-(--ex-radius-card) transition-colors duration-(--ex-duration-card) ease-(--ex-ease-crisp) data-[open]:bg-(--ex-well-bg)"
      data-slot="provider-row"
      data-testid={`provider-row-${item.id}`}
      data-open={expanded ? "" : undefined}
      data-connected={item.connected ? "" : undefined}
    >
      <button
        type="button"
        className="group/trig grid min-h-11 w-full grid-cols-[20px_minmax(0,1fr)_auto] items-center gap-2.75 rounded-(--ex-radius-card) px-2.5 py-1.75 text-start text-(--ex-text) group-not-data-[open]/prow:hover:bg-(--ex-well-bg)"
        data-slot="provider-row-trigger"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={onToggleExpand}
      >
        <span
          className={`inline-flex size-5 flex-none items-center justify-center ${item.connected ? "text-(--ex-text)" : "text-(--ex-text-muted)"}`}
          data-slot="provider-row-mark"
          data-muted={!item.connected ? "" : undefined}
          aria-hidden="true"
        >
          <ProviderMark id={item.markId} size={16} />
        </span>

        <span className="flex min-w-0 flex-col gap-0.5" data-slot="provider-row-heading">
          <span
            className="inline-flex min-w-0 items-center gap-1.5"
            data-slot="provider-row-title-line"
          >
            <span
              className="min-w-0 truncate text-(length:--ex-text-ui) leading-(--ex-leading-ui) font-medium text-(--ex-text)"
              data-slot="provider-row-title"
            >
              {item.id === "custom-endpoint" ? (
                <T>Custom OpenAI-compatible endpoint</T>
              ) : item.id === "other" ? (
                <T>Other Pi provider</T>
              ) : (
                item.name
              )}
            </span>
            {item.authKindLabel ? <ProviderAuthBadge label={item.authKindLabel} /> : null}
          </span>
          {subtitle && !(expanded && item.connected && auth) ? (
            <span
              className="min-w-0 truncate text-(length:--ex-text-micro) leading-(--ex-leading-micro) text-(--ex-text-muted)"
              data-slot="provider-row-subtitle"
            >
              {subtitle}
            </span>
          ) : null}
        </span>

        <span className="inline-flex flex-none items-center gap-2" data-slot="provider-row-right">
          {item.modelCount > 0 ? (
            <span
              className="text-(length:--ex-text-caption) whitespace-nowrap text-(--ex-text-muted) tabular-nums"
              data-slot="provider-row-count"
            >
              <T>
                <Var>{formatCountValue(item.modelCount)}</Var> models
              </T>
            </span>
          ) : null}
          {renderProviderStatus(item.status)}
          <span
            className="inline-flex h-6 items-center rounded-(--ex-radius-pill) bg-(--ex-btn-surface-bg) px-2.5 text-(length:--ex-text-micro) font-medium whitespace-nowrap text-(--ex-text) group-hover/trig:bg-(--ex-btn-surface-hover-bg)"
            data-slot="provider-row-cue"
          >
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
        <div className="px-2.5 pb-2.5" data-slot="provider-row-body">
          {auth && (!auth.catalogUnavailable || ownsActiveFlow(item, auth)) ? (
            <ProviderInlineSetupTray provider={item} auth={auth} open={expanded} />
          ) : null}
          {mode === "settings" && (item.models.length > 0 || item.connected) ? (
            <div
              className={auth ? "mt-2.5 px-1 pt-2.5 pb-0.5" : "px-1 pt-1.5 pb-0.5"}
              data-slot="provider-directory-models"
              data-has-tray={auth ? "" : undefined}
            >
              <ProviderModelsPanel
                providerId={item.customProviderId ?? item.id}
                filteredModels={filteredModels}
                hasSearchFilter={hasSearchFilter}
                allowCustomModel={item.connected}
                defaultModelId={defaultModelId}
                visibilityOverrides={overrides.visibilityOverrides}
                favoriteOverrides={overrides.favoriteOverrides}
                onChangeDefaultModel={dir.onChangeDefaultModel}
                onToggleModelVisibility={overrides.handleToggleVisibility}
                onToggleModelFavorite={overrides.handleToggleFavorite}
                onAddCustomModel={dir.onAddCustomModel}
                onDeleteCustomModel={dir.onDeleteCustomModel}
              />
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
  const overrides = useLocalModelOverrides(onToggleModelVisibility, onToggleModelFavorite);
  const q = searchQuery.trim().toLowerCase();
  const hasSearchFilter = q.length > 0;

  const projected = items.map((item) => {
    const filteredModels = item.models.filter(
      (e) => !q || [e.name, e.id, item.name].some((s) => s.toLowerCase().includes(q)),
    );
    const matches =
      !q ||
      [item.name, item.id, item.accountLabel ?? "", item.authKindLabel ?? ""].some((s) =>
        s.toLowerCase().includes(q),
      ) ||
      filteredModels.length > 0;
    return { item, filteredModels, matches };
  });

  const renderRow = ({ item, filteredModels }: (typeof projected)[number]) => (
    <ProviderDirectoryRow
      key={item.id}
      item={item}
      filteredModels={filteredModels}
      expanded={
        expandedId === item.id ||
        ownsActiveFlow(item, auth) ||
        (hasSearchFilter && mode === "settings" && filteredModels.length > 0)
      }
      hasSearchFilter={hasSearchFilter}
      mode={mode}
      auth={auth}
      defaultModelId={defaultModelId}
      overrides={overrides}
      dir={{ onChangeDefaultModel, onAddCustomModel, onDeleteCustomModel }}
      onToggleExpand={() => setExpandedId((cur) => (cur === item.id ? null : item.id))}
    />
  );

  const matching = hasSearchFilter ? projected.filter((e) => e.matches) : null;
  const mainEntries = matching
    ? []
    : projected.filter(({ item }) => item.tier !== "more" || item.connected);
  const moreEntries = matching
    ? []
    : projected.filter(({ item }) => item.tier === "more" && !item.connected);

  return (
    <div
      className="-mx-2.5 flex min-w-0 flex-col gap-1"
      data-slot="provider-directory"
      data-mode={mode}
    >
      {auth?.catalogUnavailable ? (
        <p role="alert" className={EMPTY_MSG_CLS} data-slot="provider-directory-empty">
          <T>Could not read provider authentication settings.</T>
        </p>
      ) : null}
      {matching ? (
        matching.length > 0 ? (
          matching.map(renderRow)
        ) : (
          <p className={EMPTY_MSG_CLS} data-slot="provider-directory-empty">
            <T>No matching providers or models.</T>
          </p>
        )
      ) : (
        <>
          {mainEntries.map(renderRow)}
          {moreEntries.length > 0 ? (
            <div className="mt-1" data-slot="provider-directory-more">
              <button
                type="button"
                className="inline-flex items-center gap-1.25 rounded-(--ex-radius-control) px-2.5 py-1 text-(length:--ex-text-caption) font-medium whitespace-nowrap text-(--ex-text-muted) transition-colors duration-(--ex-duration-micro) ease-(--ex-ease-crisp) hover:text-(--ex-text)"
                data-slot="provider-directory-more-toggle"
                aria-expanded={moreOpen}
                onClick={() => setMoreOpen((c) => !c)}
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
                <div className="flex flex-col gap-1 pt-1" data-slot="provider-directory-more-list">
                  {moreEntries.map(renderRow)}
                </div>
              </RevealDisclosure>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

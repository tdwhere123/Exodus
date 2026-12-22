import { T, useGT, Var } from "gt-react";
import { useId, useState } from "react";

import { ProviderMark } from "~/ui/brand/ProviderMark";
import { CaretDown, CaretRight, Plus, SlidersHorizontal } from "~/ui/icons";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";
import { formatCountValue, type ProviderModelEntry } from "../settingsTypes";
import {
  type ProviderAuthActions,
  type UpstreamProviderAuthItem,
  type ProviderModelTarget,
  providerSearch,
} from "./providerAuthModel";
import { ProviderInlineSetupTray } from "./ProviderInlineSetupTray";
import {
  ProviderAuthBadge,
  ProviderModelsPanel,
  renderProviderStatus,
  useProviderDisclosures,
} from "./ProviderModelsAccordion";
import "../settings.css";

const EMPTY_MSG_CLS =
  "mx-2.5 my-2 text-(length:--ex-text-caption) leading-(--ex-leading-caption) text-(--ex-text-muted)";
const ONBOARDING_FEATURED_IDS = new Set(["anthropic", "openai", "google", "deepseek"]);

interface ProviderAuthDirectoryProps {
  readonly items: ReadonlyArray<UpstreamProviderAuthItem>;
  readonly auth?: ProviderAuthActions | undefined;
  readonly mode?: "settings" | "onboarding" | undefined;
  readonly defaultModelKey?: string | undefined;
  readonly searchQuery?: string | undefined;
  readonly onChangeDefaultModel?: ((model: ProviderModelTarget) => void) | undefined;
  readonly onToggleModelVisibility?:
    | ((model: ProviderModelTarget, visible: boolean) => void)
    | undefined;
  readonly onToggleModelFavorite?: ((model: ProviderModelTarget) => void) | undefined;
  readonly onAddCustomModel?: ((providerId: string, slug: string) => void) | undefined;
  readonly onDeleteCustomModel?: ((providerId: string, modelId: string) => void) | undefined;
  readonly initialExpandedProviderId?: string | null | undefined;
}

function providerFlowPhase(item: UpstreamProviderAuthItem, auth: ProviderAuthActions | undefined) {
  const flow = auth?.activeFlow;
  if (
    flow &&
    (flow.providerId === item.id ||
      (flow.methodId !== null && item.methods.some((m) => m.methodId === flow.methodId)))
  )
    return flow.phase;
  return undefined;
}

function ownsActiveFlow(item: UpstreamProviderAuthItem, auth: ProviderAuthActions | undefined) {
  const phase = providerFlowPhase(item, auth);
  return phase === "starting" || phase === "waiting" || phase === "verifying";
}

function ProviderDirectoryRow({
  item,
  filteredModels,
  expanded: requestedOpen,
  hasSearchFilter,
  mode,
  auth,
  defaultModelKey,
  dir,
  onToggleExpand,
}: {
  readonly item: UpstreamProviderAuthItem;
  readonly filteredModels: ReadonlyArray<ProviderModelEntry>;
  readonly expanded: boolean;
  readonly hasSearchFilter: boolean;
  readonly mode: "settings" | "onboarding";
  readonly auth?: ProviderAuthActions | undefined;
  readonly defaultModelKey: string;
  readonly dir: Pick<
    ProviderAuthDirectoryProps,
    | "onChangeDefaultModel"
    | "onToggleModelVisibility"
    | "onToggleModelFavorite"
    | "onAddCustomModel"
    | "onDeleteCustomModel"
  >;
  readonly onToggleExpand: () => void;
}) {
  const panelId = useId();
  const gt = useGT();
  const [manage, setManage] = useState(false);
  const pending = ownsActiveFlow(item, auth);
  const expanded = requestedOpen || pending;
  const ready = mode === "settings" && item.status === "connected" && item.models.length > 0;
  const setupRequired =
    !ready || pending || !!auth?.error || providerFlowPhase(item, auth) === "failed";
  const showSetup = setupRequired || manage;
  const offerConnection =
    mode === "settings" &&
    !expanded &&
    auth &&
    !auth.catalogUnavailable &&
    item.status === "disconnected";
  const subtitle =
    item.accountLabel || (item.modelCount === 0 ? item.unavailableReason : undefined);

  return (
    <div
      className="group/prow rounded-(--ex-radius-card) transition-colors duration-(--ex-duration-card) ease-(--ex-ease-crisp) data-[open]:bg-(--ex-well-bg)"
      data-slot="provider-row"
      data-testid={`provider-row-${item.id}`}
      data-open={expanded ? "" : undefined}
      data-connected={item.connected ? "" : undefined}
      data-ready={ready ? "" : undefined}
      data-offer-connection={offerConnection ? "" : undefined}
    >
      <div className="flex items-center">
        <button
          type="button"
          className="group/trig grid min-h-11 w-full grid-cols-[20px_minmax(0,1fr)_auto] items-center gap-2.75 rounded-(--ex-radius-card) px-2.5 py-1.75 text-start text-(--ex-text) group-not-data-[open]/prow:hover:bg-(--ex-well-bg)"
          data-slot="provider-row-trigger"
          aria-expanded={expanded}
          aria-controls={panelId}
          disabled={pending}
          onClick={() => {
            setManage(false);
            onToggleExpand();
          }}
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
              {!ready && item.authKindLabel ? (
                <ProviderAuthBadge label={item.authKindLabel} />
              ) : null}
            </span>
            {subtitle && !ready && !(expanded && item.connected && auth) ? (
              <span
                className="min-w-0 truncate text-(length:--ex-text-micro) leading-(--ex-leading-micro) text-(--ex-text-muted)"
                data-slot="provider-row-subtitle"
              >
                {subtitle}
              </span>
            ) : null}
          </span>

          <span className="inline-flex flex-none items-center gap-2" data-slot="provider-row-right">
            {item.modelCount > 0 && !(ready && expanded) ? (
              <span
                className="text-(length:--ex-text-caption) whitespace-nowrap text-(--ex-text-muted) tabular-nums"
                data-slot="provider-row-count"
              >
                <T>
                  <Var>{formatCountValue(item.modelCount)}</Var> models
                </T>
              </span>
            ) : null}
            {ready && !pending ? (
              <>
                {renderProviderStatus(item.status, true)}
                {expanded ? (
                  <CaretDown size={13} aria-hidden="true" />
                ) : (
                  <CaretRight size={13} aria-hidden="true" />
                )}
              </>
            ) : offerConnection ? (
              <>
                <Plus size={15} aria-hidden="true" />
                <span className="sr-only">
                  <T>Connect</T>
                </span>
              </>
            ) : (
              renderProviderStatus(item.status)
            )}
            {!ready && !offerConnection && !pending && (
              <span
                className="inline-flex h-6 items-center rounded-(--ex-radius-pill) bg-(--ex-btn-surface-bg) px-2.5 text-(length:--ex-text-micro) font-medium whitespace-nowrap text-(--ex-text) group-hover/trig:bg-(--ex-btn-surface-hover-bg)"
                data-slot="provider-row-cue"
              >
                {expanded ? (
                  <T>Close</T>
                ) : !auth || auth.catalogUnavailable ? (
                  <T>View</T>
                ) : item.connected ? (
                  <T>Manage</T>
                ) : (
                  <T>Connect</T>
                )}
              </span>
            )}
          </span>
        </button>
        {expanded &&
          !setupRequired &&
          auth &&
          !auth.catalogUnavailable &&
          item.methods.length > 0 && (
            <div className="pr-2">
              <Tooltip>
                <TooltipTrigger
                  render={<Button size="icon-sm" variant="ghost-muted" />}
                  aria-label={gt("Connection settings")}
                  aria-expanded={showSetup}
                  onClick={() => setManage(!manage)}
                >
                  <SlidersHorizontal aria-hidden="true" />
                </TooltipTrigger>
                <TooltipPopup>{gt("Connection settings")}</TooltipPopup>
              </Tooltip>
            </div>
          )}
      </div>

      <RevealDisclosure open={expanded} id={panelId}>
        <div className="px-2.5 pb-2.5" data-slot="provider-row-body">
          {auth && showSetup && (!auth.catalogUnavailable || pending) ? (
            <ProviderInlineSetupTray provider={item} auth={auth} open={expanded} />
          ) : null}
          {mode === "settings" && (item.models.length > 0 || item.connected) ? (
            <div
              className={auth && showSetup ? "mt-2.5 px-1 pt-2.5 pb-0.5" : "px-1 pt-1.5 pb-0.5"}
              data-slot="provider-directory-models"
              data-has-tray={auth && showSetup ? "" : undefined}
            >
              <ProviderModelsPanel
                providerId={item.customProviderId ?? item.id}
                filteredModels={filteredModels}
                hasSearchFilter={hasSearchFilter}
                allowCustomModel={item.connected}
                defaultModelKey={defaultModelKey}
                {...dir}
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
  defaultModelKey = "",
  searchQuery = "",
  onChangeDefaultModel,
  onToggleModelVisibility,
  onToggleModelFavorite,
  onAddCustomModel,
  onDeleteCustomModel,
  initialExpandedProviderId = null,
}: ProviderAuthDirectoryProps) {
  const [moreOpen, setMoreOpen] = useState(false);
  const q = searchQuery.trim().toLowerCase();
  const hasSearchFilter = q.length > 0;
  const disclosure = useProviderDisclosures(q, initialExpandedProviderId, "single");
  const matchesQuery = providerSearch(q);

  const projected = items.map((item) => {
    const fields = [item.name, item.id, item.accountLabel, item.authKindLabel];
    const providerMatch = matchesQuery(...fields);
    const filteredModels = providerMatch
      ? item.models
      : item.models.filter((e) => matchesQuery(...fields, e.name, e.id));
    return { item, filteredModels, matches: providerMatch || filteredModels.length > 0 };
  });
  if (mode === "settings") {
    projected.sort(
      (a, b) =>
        Number(b.item.connected) - Number(a.item.connected) ||
        Number(a.item.id === "custom-endpoint") - Number(b.item.id === "custom-endpoint"),
    );
  }

  const renderRow = ({ item, filteredModels }: (typeof projected)[number]) => (
    <ProviderDirectoryRow
      key={item.id}
      item={item}
      filteredModels={filteredModels}
      {...disclosure(item.id, mode === "settings" && filteredModels.length > 0)}
      hasSearchFilter={hasSearchFilter}
      mode={mode}
      auth={auth}
      defaultModelKey={defaultModelKey}
      dir={{
        onChangeDefaultModel,
        onToggleModelVisibility,
        onToggleModelFavorite,
        onAddCustomModel,
        onDeleteCustomModel,
      }}
    />
  );

  // A filter must not hide a pending sign-in or its cancellation control.
  const matching = hasSearchFilter
    ? projected.filter((e) => e.matches || ownsActiveFlow(e.item, auth))
    : null;
  const hasConnections = mode === "settings" && items.some((item) => item.connected);
  const mainEntries = [];
  const moreEntries = [];
  let customEndpoint;
  for (const entry of matching ?? projected) {
    const { item } = entry;
    if (!matching && !hasConnections && !item.connected && item.id === "custom-endpoint") {
      customEndpoint = entry;
      continue;
    }
    const availableToAdd = hasConnections
      ? item.status === "disconnected"
      : mode === "onboarding"
        ? !ONBOARDING_FEATURED_IDS.has(item.id)
        : item.tier === "more";
    if (
      !matching &&
      availableToAdd &&
      !item.connected &&
      !ownsActiveFlow(item, auth) &&
      item.id !== initialExpandedProviderId
    ) {
      moreEntries.push(entry);
    } else {
      mainEntries.push(entry);
    }
  }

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
      {matching?.length === 0 && (
        <p className={EMPTY_MSG_CLS} data-slot="provider-directory-empty">
          <T>No matching providers or models.</T>
        </p>
      )}
      {mainEntries.map(renderRow)}
      {moreEntries.length > 0 && (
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
            {hasConnections ? (
              <span>
                <T>Add provider</T>
              </span>
            ) : (
              <span>
                <T>
                  More providers (<Var>{moreEntries.length}</Var>)
                </T>
              </span>
            )}
          </button>
          <RevealDisclosure open={moreOpen}>
            <div className="flex flex-col gap-1 pt-1" data-slot="provider-directory-more-list">
              {moreEntries.map(renderRow)}
            </div>
          </RevealDisclosure>
        </div>
      )}
      {customEndpoint && renderRow(customEndpoint)}
    </div>
  );
}

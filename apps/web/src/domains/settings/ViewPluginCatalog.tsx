import { T, useGT, useMessages } from "gt-react";
import { useId, useLayoutEffect, useRef, useState } from "react";

import { FormSection } from "~/ui/form/FormSection";
import { Check, Layout, MagnifyingGlass, Plus } from "~/ui/icons";
import { SegmentedControl, type SegmentedControlItem } from "~/ui/navigation/SegmentedControl";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { SettingsJumpTarget } from "./navigation/SettingsJumpTarget";
import { VIEW_CATALOG_SPECS } from "./navigation/settingsNavigation";
import type { CatalogFilter, ViewCapabilityToggle } from "./settingsTypes";
import { matchesCatalogTerms } from "./view-catalog/BundledCapabilities";
import {
  VIEW_PREVIEW_ORDER,
  ViewCatalogPreview,
  hasViewCatalogScreenshot,
} from "./view-catalog/ViewCatalogPreview";
import "./view-catalog/viewPluginCatalog.css";

export { BundledCapabilities } from "./view-catalog/BundledCapabilities";

type Status = CatalogFilter["status"];
type Category = Exclude<Status, "all" | "enabled">;

function categoryFor(cap: ViewCapabilityToggle): Category {
  const category = VIEW_CATALOG_SPECS[cap.id]?.[2] ?? cap.category;
  if (category === "workflow" || cap.id === "observation") return "activity";
  if (category === "runtime" || category === "preview") return "runtime";
  return "code";
}

const rank = new Map<string, number>(VIEW_PREVIEW_ORDER.map((id, index) => [id, index]));

function ViewCard({
  cap,
  description,
  screenshot = false,
  onToggle,
}: {
  readonly cap: ViewCapabilityToggle;
  readonly description: string;
  readonly screenshot?: boolean;
  readonly onToggle?: (button: HTMLButtonElement, enabled: boolean) => void;
}) {
  const gt = useGT();
  const detailId = useId();
  const [step, setStep] = useState<"closed" | "details" | "confirm">("closed");
  const trigger = useRef<HTMLButtonElement>(null);
  const cancelRemoval = useRef<HTMLButtonElement>(null);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Focus the safe choice in the newly mounted, inline confirmation.
  useLayoutEffect(() => {
    if (step === "confirm") cancelRemoval.current?.focus();
  }, [step]);
  const showing = cap.enabled && step !== "closed";
  const action = cap.enabled
    ? gt("{view} added. Manage view", { view: cap.name })
    : gt("Add {view}", { view: cap.name });
  const closeDetails = () => {
    setStep("closed");
    trigger.current?.focus();
  };
  return (
    <article
      data-slot="view-store-card"
      data-plugin-id={cap.id}
      data-catalog-no-preview={!screenshot ? "" : undefined}
      data-coming-soon={cap.comingSoon ? "" : undefined}
      data-enabled={cap.enabled && !cap.comingSoon ? "" : undefined}
      onKeyDown={(event) => {
        if (
          showing &&
          event.key === "Escape" &&
          !event.defaultPrevented &&
          !event.repeat &&
          !event.nativeEvent.isComposing
        ) {
          event.preventDefault();
          event.stopPropagation();
          closeDetails();
        }
      }}
    >
      <div data-catalog-card-cover="">
        {screenshot && <ViewCatalogPreview id={cap.id} />}
        <div data-catalog-card-footer="">
          <div data-slot="view-label">
            <h3>{cap.name}</h3>
            <p>{description}</p>
          </div>
          {cap.comingSoon ? (
            <Badge size="sm" variant="secondary">
              <T>In development</T>
            </Badge>
          ) : (
            <button
              ref={trigger}
              type="button"
              data-catalog-card-action=""
              data-added={cap.enabled ? "" : undefined}
              aria-label={action}
              aria-expanded={cap.enabled ? showing : undefined}
              aria-controls={showing ? detailId : undefined}
              disabled={!cap.enabled && !onToggle}
              onClick={(event) => {
                if (cap.enabled) setStep(showing ? "closed" : "details");
                else onToggle?.(event.currentTarget, true);
              }}
            >
              {cap.enabled ? (
                <>
                  <Check size={13} aria-hidden="true" />
                  <T>Added</T>
                </>
              ) : (
                <Plus size={16} aria-hidden="true" />
              )}
            </button>
          )}
        </div>
      </div>
      {showing && (
        <div data-catalog-card-detail="" id={detailId}>
          {step === "confirm" ? (
            <>
              <p>
                <T>
                  This makes the view unavailable in all spaces and may close an open view. Saved
                  layouts and Bot permissions stay unchanged.
                </T>
              </p>
              <div data-catalog-confirm-actions="">
                <Button ref={cancelRemoval} size="xs" variant="ghost-muted" onClick={closeDetails}>
                  <T>Cancel</T>
                </Button>
                <Button
                  size="xs"
                  variant="destructive"
                  onClick={() => {
                    const button = trigger.current;
                    closeDetails();
                    if (button) onToggle?.(button, false);
                  }}
                >
                  <T>Remove view</T>
                </Button>
              </div>
            </>
          ) : (
            <>
              <p>
                <T>Available in all spaces. This does not give a Bot access.</T>
              </p>
              {onToggle ? (
                <Button size="xs" variant="ghost-muted" onClick={() => setStep("confirm")}>
                  <T>Remove from global views</T>
                </Button>
              ) : null}
            </>
          )}
        </div>
      )}
    </article>
  );
}

export function ViewPluginCatalog({
  capabilities,
  onToggleViewCapability,
  filter,
}: {
  readonly capabilities: ReadonlyArray<ViewCapabilityToggle>;
  readonly onToggleViewCapability?: ((capabilityId: string, enabled: boolean) => void) | undefined;
  readonly filter?: readonly [CatalogFilter, (next: CatalogFilter) => void] | undefined;
}) {
  const gt = useGT();
  const tr = useMessages();
  const local = useState<CatalogFilter>({ query: "", status: "all" });
  const [{ query, status }, setFilter] = filter ?? local;
  const searchRef = useRef<HTMLInputElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const pendingRemoval = useRef<{ id: string; button: HTMLButtonElement } | null>(null);
  const categories = {
    code: gt("Code"),
    runtime: gt("Run & preview"),
    activity: gt("Activity"),
  } satisfies Record<Category, string>;
  const terms = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  const configurable = capabilities.filter((cap) => cap.disableable !== false);
  const total = configurable.filter((cap) => !cap.comingSoon).length;
  const totalAdded = configurable.filter((cap) => !cap.comingSoon && cap.enabled).length;
  const items = configurable.flatMap((cap) => {
    const spec = VIEW_CATALOG_SPECS[cap.id];
    const description =
      cap.description ??
      (spec ? tr(spec[1]) : gt("Optional panel that loads on demand in your spaces."));
    const category = categoryFor(cap);
    return matchesCatalogTerms(terms, [
      cap.name,
      cap.id,
      description,
      categories[category],
      cap.versionLabel,
    ])
      ? [{ cap, description, category }]
      : [];
  });
  const optional = items.filter(({ cap }) => !cap.comingSoon);
  const comingSoon = items.filter(
    ({ cap, category }) =>
      cap.comingSoon && (status === "all" || status === "enabled" || category === status),
  );
  const filtered = optional
    .filter(
      ({ cap, category }) =>
        status === "all" || (status === "enabled" ? cap.enabled : category === status),
    )
    .toSorted((a, b) => (rank.get(a.cap.id) ?? rank.size) - (rank.get(b.cap.id) ?? rank.size));
  const photographed = filtered.filter(({ cap }) => hasViewCatalogScreenshot(cap.id));
  const unphotographed = filtered.filter(({ cap }) => !hasViewCatalogScreenshot(cap.id));
  const renderView = ({ cap, description }: (typeof filtered)[number], screenshot: boolean) => (
    <ViewCard
      key={cap.id}
      cap={cap}
      description={description}
      screenshot={screenshot}
      {...(onToggleViewCapability
        ? {
            onToggle: (button: HTMLButtonElement, enabled: boolean) => {
              if (status === "enabled" && !enabled) pendingRemoval.current = { id: cap.id, button };
              onToggleViewCapability(cap.id, enabled);
            },
          }
        : {})}
    />
  );
  const statusItems: ReadonlyArray<SegmentedControlItem<Status>> = [
    { id: "all", label: <T>All</T> },
    { id: "code", label: categories.code },
    { id: "runtime", label: categories.runtime },
    { id: "activity", label: categories.activity },
    { id: "enabled", label: <T>Added</T> },
  ];
  const search = (next: string, scope: Status = status) => {
    pendingRemoval.current = null;
    setFilter({ query: next, status: scope });
  };

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- The authoritative readback removed a focused card from Added; restore focus to the selected filter.
  useLayoutEffect(() => {
    const removed = pendingRemoval.current;
    if (!removed || status !== "enabled" || filtered.some(({ cap }) => cap.id === removed.id))
      return;
    pendingRemoval.current = null;
    if (document.activeElement === document.body || document.activeElement === removed.button) {
      toolbarRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
    }
  });

  return (
    <>
      <FormSection
        data-view-catalog=""
        title={
          <>
            <span data-catalog-kicker="" aria-hidden="true">
              <T>Applies to all spaces</T>
            </span>
            <SettingsJumpTarget id="view-catalog">{gt("Views in all spaces")}</SettingsJumpTarget>
          </>
        }
        description={gt(
          "Screenshots use example data. Adding a view does not change Bot permissions.",
        )}
        action={
          total ? (
            <span data-catalog-ratio="" role="status" aria-atomic="true">
              {gt("{enabled} of {total} added", { enabled: totalAdded, total })}
            </span>
          ) : undefined
        }
      >
        <div data-slot="catalog-toolbar" ref={toolbarRef}>
          {total > 0 && (
            <SegmentedControl
              variant="text"
              ariaLabel={gt("Filter workspace views")}
              items={statusItems}
              value={status}
              onValueChange={(next) => search(query, next)}
            />
          )}
          <div data-catalog-search="">
            <MagnifyingGlass size={15} aria-hidden="true" />
            <Input
              ref={searchRef}
              unstyled
              size="sm"
              type="search"
              aria-label={gt("Search views")}
              placeholder={gt("Search views")}
              value={query}
              onChange={(event) => search(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key === "Escape" &&
                  query &&
                  !event.nativeEvent.isComposing &&
                  !event.repeat
                ) {
                  event.preventDefault();
                  event.stopPropagation();
                  search("");
                }
              }}
            />
          </div>
        </div>
        {!filtered.length ? (
          <div data-slot="catalog-empty">
            <div data-catalog-empty-mark="" aria-hidden="true">
              {terms.length ? <MagnifyingGlass size={23} /> : <Layout size={23} />}
            </div>
            <p role="status">
              {status === "enabled" && optional.length ? (
                <T>No views added</T>
              ) : terms.length || optional.length ? (
                <T>No matching views</T>
              ) : (
                <T>No configurable views</T>
              )}
            </p>
            {terms.length > 0 || status !== "all" ? (
              <Button
                size="xs"
                variant="ghost-muted"
                onClick={() => {
                  search("", "all");
                  searchRef.current?.focus();
                }}
              >
                <T>Clear filter</T>
              </Button>
            ) : null}
          </div>
        ) : (
          <>
            {photographed.length > 0 && (
              <div
                data-slot="view-store-grid"
                role="group"
                aria-label={gt("Views with screenshots")}
              >
                {photographed.map((item) => renderView(item, true))}
              </div>
            )}
            {unphotographed.length > 0 && (
              <div data-catalog-quiet-section="">
                <h3>
                  <T>Other views</T>
                </h3>
                <div data-catalog-quiet-list="">
                  {unphotographed.map((item) => renderView(item, false))}
                </div>
              </div>
            )}
          </>
        )}
        {filtered.length > 0 && onToggleViewCapability && (
          <p data-catalog-hint="">
            <T>Select an added view to manage its global availability.</T>
          </p>
        )}
      </FormSection>
      {comingSoon.length ? (
        <FormSection data-view-catalog-planned="" title={<T>Coming soon</T>}>
          <div data-catalog-quiet-list="">
            {comingSoon.map(({ cap, description }) => (
              <ViewCard key={cap.id} cap={cap} description={description} />
            ))}
          </div>
        </FormSection>
      ) : null}
    </>
  );
}

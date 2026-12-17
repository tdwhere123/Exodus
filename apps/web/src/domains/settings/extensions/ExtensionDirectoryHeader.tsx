import { msg, useMessages, useGT } from "gt-react";
import type { RefObject } from "react";
import { ArrowBendUpLeft, CaretRight, MagnifyingGlass, Plus, X } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { SegmentedControl } from "~/ui/navigation/SegmentedControl";
export type Scope = "discover" | "installed";
export type Kind = "plugin" | "skill" | "mcp";
export type Filter = Kind | "all" | "view" | "automation";
export type Browse = { readonly filter: Filter; readonly query: string };

export function ExtensionDirectoryHeader({
  scope,
  setScope,
  search,
  browse,
  updateBrowse,
  selectCategory,
  filterNames,
  detailLabel,
  fromAdd,
  manager,
  back,
  goTo,
  hostLabel,
  connected,
  onClose,
}: {
  scope: Scope;
  setScope: (value: Scope) => void;
  search: RefObject<HTMLInputElement | null>;
  browse: Browse;
  updateBrowse: (patch: Partial<Browse>) => void;
  selectCategory: (filter: Filter) => void;
  filterNames: Record<Filter, string>;
  detailLabel: string | null;
  fromAdd: boolean;
  manager: boolean;
  back: () => void;
  goTo: (target: "root" | "category" | "add") => void;
  hostLabel: string | undefined;
  connected: boolean;
  onClose: () => void;
}) {
  const gt = useGT();
  const t = useMessages();
  const detail = detailLabel !== null;
  const category = browse.filter !== "all";
  const discoverLabel = gt("Discover");
  const installedLabel = gt("Installed & connected");
  return (
    <>
      {" "}
      <div data-market-navigation="">
        <nav aria-label={gt("Extension directory")}>
          {(detail || category) && (
            <button type="button" onClick={() => goTo("root")}>
              {gt("Extensions")}
            </button>
          )}
          {category && (
            <>
              <CaretRight size={12} aria-hidden="true" />
              <button type="button" onClick={() => goTo("category")}>
                {filterNames[browse.filter]}
              </button>
            </>
          )}
          {detail && (
            <>
              {fromAdd && (
                <>
                  <CaretRight size={12} aria-hidden="true" />
                  <button type="button" onClick={() => goTo("add")}>
                    {gt("Add")}
                  </button>
                </>
              )}
              <CaretRight size={12} aria-hidden="true" />
              {manager ? (
                <button type="button" onClick={back}>
                  {gt("Back to extension details")}
                </button>
              ) : (
                <span aria-current="page">{detailLabel}</span>
              )}
            </>
          )}
        </nav>
        <div data-market-utilities="">
          {!detail && (
            <span data-extension-host="" data-connected={connected ? "" : undefined}>
              {hostLabel
                ? t(msg("Host: {name}"), { name: hostLabel })
                : !connected
                  ? gt("Host not connected")
                  : gt("Waiting for host capability information…")}
            </span>
          )}
          <Button size="xs" variant="ghost-muted" onClick={onClose}>
            <ArrowBendUpLeft size={14} aria-hidden="true" />
            {gt("Back to workspace")}
          </Button>
        </div>
      </div>
      {!detail && (
        <>
          <header data-capabilities-header="">
            <div>
              <h1 data-capabilities-heading="" tabIndex={-1}>
                {category ? filterNames[browse.filter] : gt("Extensions")}
              </h1>
              <p>
                {browse.filter === "view"
                  ? gt("Choose the tools that appear in your workspace.")
                  : scope === "discover"
                    ? gt("Explore workspace views and give your Bots new abilities.")
                    : gt("Manage what you use and who can use it.")}
              </p>
            </div>
            <div data-market-tools="">
              <div data-extension-search="" role="search">
                <MagnifyingGlass size={16} aria-hidden="true" />
                <input
                  type="search"
                  aria-label={
                    scope === "discover"
                      ? gt("Search extensions")
                      : gt("Search installed extensions")
                  }
                  placeholder={
                    scope === "discover"
                      ? gt("Search extensions")
                      : gt("Search installed extensions")
                  }
                  ref={search}
                  value={browse.query}
                  onChange={(event) => updateBrowse({ query: event.target.value })}
                />
                {browse.query && (
                  <button
                    type="button"
                    onClick={() => {
                      updateBrowse({ query: "" });
                      search.current?.focus();
                    }}
                    aria-label={gt("Clear search")}
                  >
                    <X size={15} aria-hidden="true" />
                  </button>
                )}
              </div>
              <Button size="sm" data-extension-origin="add" onClick={() => goTo("add")}>
                <Plus aria-hidden="true" size={14} />
                {gt("Add")}
              </Button>
            </div>
          </header>
          <div data-extension-nav="">
            <SegmentedControl
              variant="text"
              ariaLabel={gt("Extension directory")}
              items={[
                { id: "discover", label: discoverLabel },
                { id: "installed", label: installedLabel },
              ]}
              value={scope}
              onValueChange={setScope}
            />
            <div data-extension-filters="" role="group" aria-label={gt("Extension type")}>
              {(Object.keys(filterNames) as Filter[]).map((filter) => (
                <button
                  type="button"
                  key={filter}
                  aria-pressed={browse.filter === filter}
                  onClick={() => selectCategory(filter)}
                >
                  {filterNames[filter]}
                </button>
              ))}
            </div>
          </div>
        </>
      )}
    </>
  );
}

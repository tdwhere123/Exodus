import { T, useGT } from "gt-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useState, type ReactNode } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import {
  Bug,
  DeviceMobile,
  File,
  FlowArrow,
  GitBranch,
  GitDiff,
  GitPullRequest,
  Globe,
  Layout,
  MagnifyingGlass,
  TerminalWindow,
  type Icon,
} from "~/ui/icons";
import { EXODUS_EASE_CRISP } from "~/ui/motion/motionTokens";
import { SegmentedControl, type SegmentedControlItem } from "~/ui/navigation/SegmentedControl";
import { Badge } from "~/ui/primitives/badge";
import { Switch } from "~/ui/primitives/switch";
import type {
  ViewCapabilityCategory,
  ViewCapabilityIconId,
  ViewCapabilityToggle,
} from "./settingsTypes";
import "./settings.css";

type CatalogStatusFilter = "all" | "enabled" | "available";
type CatalogGroupKey = "code-files" | "source-control" | "runtime";
type CatalogCategoryFilter = "all" | CatalogGroupKey;

export interface ViewPluginCatalogProps {
  readonly capabilities: ReadonlyArray<ViewCapabilityToggle>;
  readonly onToggleViewCapability?: ((capabilityId: string, enabled: boolean) => void) | undefined;
}

const PLANNED_PLUGIN_IDS: ReadonlySet<string> = new Set();

const iconByKind: Readonly<Record<ViewCapabilityIconId, Icon>> = {
  git: GitBranch,
  diff: GitDiff,
  pr: GitPullRequest,
  issue: Bug,
  terminal: TerminalWindow,
  browser: Globe,
  device: DeviceMobile,
  files: File,
  workflow: FlowArrow,
  search: MagnifyingGlass,
};

function resolveCapabilityIcon(capability: ViewCapabilityToggle): Icon {
  if (capability.icon) return iconByKind[capability.icon];
  const normalized = capability.id.toLowerCase();
  if (normalized === "diff" || normalized.includes("diff")) return GitDiff;
  if (normalized === "pr" || normalized.includes("pull")) return GitPullRequest;
  if (normalized === "issue" || normalized.includes("bug")) return Bug;
  if (normalized.includes("git")) return GitBranch;
  if (normalized.includes("term") || normalized.includes("shell")) return TerminalWindow;
  if (
    normalized.includes("browser") ||
    normalized.includes("preview") ||
    normalized.includes("web")
  ) {
    return Globe;
  }
  if (
    normalized.includes("device") ||
    normalized.includes("sim") ||
    normalized.includes("mobile")
  ) {
    return DeviceMobile;
  }
  if (normalized.includes("file") || normalized.includes("tree") || normalized.includes("doc")) {
    return File;
  }
  if (normalized.includes("workflow") || normalized.includes("auto")) return FlowArrow;
  if (normalized.includes("search") || normalized.includes("find")) return MagnifyingGlass;
  return Layout;
}

function resolveCatalogGroup(capability: ViewCapabilityToggle): CatalogGroupKey {
  const category: ViewCapabilityCategory | undefined = capability.category;
  if (category === "code-files" || category === "reading") return "code-files";
  if (category === "source-control") return "source-control";
  if (category === "runtime" || category === "preview" || category === "workflow") return "runtime";

  const normalized = capability.id.toLowerCase();
  if (
    normalized === "file" ||
    normalized === "files" ||
    normalized === "diff" ||
    normalized.includes("doc")
  ) {
    return "code-files";
  }
  if (
    normalized === "git" ||
    normalized === "pr" ||
    normalized === "issue" ||
    normalized.includes("pull")
  ) {
    return "source-control";
  }
  return "runtime";
}

function renderGroupLabel(group: CatalogGroupKey): ReactNode {
  switch (group) {
    case "code-files":
      return <T>Code & Files</T>;
    case "source-control":
      return <T>Source Control & Collaboration</T>;
    case "runtime":
      return <T>Environment & Runtime</T>;
  }
}

function renderShortCategoryLabel(group: CatalogGroupKey): ReactNode {
  switch (group) {
    case "code-files":
      return <T>Code & Files</T>;
    case "source-control":
      return <T>Source Control</T>;
    case "runtime":
      return <T>Runtime</T>;
  }
}

function resolveDefaultDescription(capability: ViewCapabilityToggle): ReactNode {
  if (capability.description) return capability.description;
  const normalized = capability.id.toLowerCase();
  if (normalized === "file" || normalized.includes("file")) {
    return <T>Browse repository files, inspect code, and edit workspace documents.</T>;
  }
  if (normalized === "diff" || normalized.includes("diff")) {
    return <T>Review uncommitted changes, branch diffs, and line-by-line patches.</T>;
  }
  if (normalized === "git" || normalized.includes("git")) {
    return (
      <T>
        Stage hunks and files, commit, amend, switch branches, cherry-pick, and manage worktrees.
      </T>
    );
  }
  if (normalized === "pr" || normalized.includes("pull")) {
    return <T>Inspect project PRs, CI checks, review threads, and diffs.</T>;
  }
  if (normalized === "issue") {
    return <T>Browse project issue trackers, view threads, comment, and update status.</T>;
  }
  if (normalized.includes("term")) {
    return <T>Interactive host shell scoped to the active project.</T>;
  }
  if (normalized.includes("browser") || normalized.includes("preview")) {
    return <T>Live interactive dev-server and web preview inside the workspace.</T>;
  }
  if (normalized.includes("workflow")) {
    return (
      <T>
        Turn this on to create a workflow file when the host folder is empty, start an authorized
        run, and answer a waiting question with an optional reason. The plugin stays unloaded until
        you enable it.
      </T>
    );
  }
  if (normalized.includes("device")) {
    return <T>Discover devices on configured hosts and open interactive sessions.</T>;
  }
  return <T>Optional panel that loads on demand in your spaces.</T>;
}

function isComingSoonCapability(capability: ViewCapabilityToggle): boolean {
  return capability.comingSoon === true || PLANNED_PLUGIN_IDS.has(capability.id.toLowerCase());
}

export function ViewPluginCatalog({
  capabilities,
  onToggleViewCapability,
}: ViewPluginCatalogProps) {
  const gt = useGT();
  const prefersReducedMotion = useReducedMotion();
  const [statusFilter, setStatusFilter] = useState<CatalogStatusFilter>("all");
  const [categoryFilter, setCategoryFilter] = useState<CatalogCategoryFilter>("all");
  // Keep cards in place after a user toggles them under a filtered tab so they never yank away mid-click.
  const [pinnedIds, setPinnedIds] = useState<ReadonlySet<string>>(() => new Set());

  // Core non-disableable views are part of the shell and never appear as optional plugins.
  const catalogItems = capabilities.filter((item) => item.disableable !== false);
  const optionalPlugins = catalogItems.filter((item) => !isComingSoonCapability(item));
  const comingSoonPlugins = catalogItems.filter(isComingSoonCapability);

  const enabledCount = optionalPlugins.filter((item) => item.enabled).length;
  const availableCount = optionalPlugins.length - enabledCount;

  const filteredPlugins = optionalPlugins.filter((item) => {
    const group = resolveCatalogGroup(item);
    if (categoryFilter !== "all" && group !== categoryFilter) return false;
    if (pinnedIds.has(item.id)) return true;
    if (statusFilter === "enabled") return item.enabled;
    if (statusFilter === "available") return !item.enabled;
    return true;
  });

  const handleStatusFilterChange = (next: CatalogStatusFilter) => {
    setStatusFilter(next);
    setPinnedIds(new Set());
  };

  const handleCategoryFilterChange = (next: CatalogCategoryFilter) => {
    setCategoryFilter(next);
    setPinnedIds(new Set());
  };

  const handleToggle = (capabilityId: string, enabled: boolean) => {
    if (statusFilter !== "all") {
      setPinnedIds((current) => {
        const next = new Set(current);
        next.add(capabilityId);
        return next;
      });
    }
    onToggleViewCapability?.(capabilityId, enabled);
  };

  const filterItems: ReadonlyArray<SegmentedControlItem<CatalogStatusFilter>> = [
    { id: "all", label: <T>All</T>, count: optionalPlugins.length },
    { id: "enabled", label: <T>Enabled</T>, count: enabledCount },
    { id: "available", label: <T>Available</T>, count: availableCount },
  ];

  const categoryTabs: ReadonlyArray<{
    readonly id: CatalogCategoryFilter;
    readonly label: ReactNode;
  }> = [
    { id: "all", label: <T>All categories</T> },
    { id: "code-files", label: renderGroupLabel("code-files") },
    { id: "source-control", label: renderGroupLabel("source-control") },
    { id: "runtime", label: renderGroupLabel("runtime") },
  ];

  const cardTransition = prefersReducedMotion
    ? { duration: 0 }
    : { duration: 0.18, ease: EXODUS_EASE_CRISP };

  return (
    <>
      <FormSection
        title={<T>Workspace plugins</T>}
        description={<T>Disabling a view unloads its UI without changing Bot permissions.</T>}
        action={
          optionalPlugins.length > 0 ? (
            <SegmentedControl
              ariaLabel={gt("Filter view plugins")}
              items={filterItems}
              value={statusFilter}
              onValueChange={handleStatusFilterChange}
            />
          ) : undefined
        }
      >
        {optionalPlugins.length > 0 ? (
          <div
            role="tablist"
            aria-label={gt("Plugin categories")}
            data-slot="view-store-category-bar"
          >
            {categoryTabs.map((tab) => {
              const active = categoryFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-slot="view-store-category-pill"
                  data-active={active ? "" : undefined}
                  onClick={() => handleCategoryFilterChange(tab.id)}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        ) : null}

        {optionalPlugins.length === 0 ? (
          <InsetGroup>
            <FormRow
              label={<T>No configurable views</T>}
              description={<T>Optional workspace plugins appear here.</T>}
            />
          </InsetGroup>
        ) : filteredPlugins.length === 0 ? (
          <InsetGroup>
            <FormRow
              label={
                statusFilter === "available" ? (
                  <T>All views are enabled</T>
                ) : (
                  <T>No views enabled</T>
                )
              }
              description={
                statusFilter === "available" ? (
                  <T>Switch back to All to manage enabled views.</T>
                ) : (
                  <T>Turn on a plugin in Available to load it in your spaces.</T>
                )
              }
            />
          </InsetGroup>
        ) : (
          <div data-slot="view-store-grid">
            <AnimatePresence initial={false} mode="popLayout">
              {filteredPlugins.map((capability) => {
                const IconComponent = resolveCapabilityIcon(capability);
                const group = resolveCatalogGroup(capability);
                const isBuiltIn = capability.builtIn !== false;

                return (
                  <motion.article
                    key={capability.id}
                    layout={!prefersReducedMotion}
                    initial={prefersReducedMotion ? false : { opacity: 0, scale: 0.985 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, scale: 0.985 }}
                    transition={cardTransition}
                    data-slot="view-store-card"
                    data-plugin-id={capability.id}
                    data-enabled={capability.enabled ? "" : undefined}
                  >
                    <div data-slot="view-store-card-header">
                      <span data-slot="view-store-icon-tile" aria-hidden="true">
                        <IconComponent size={17} weight="regular" />
                      </span>
                      <div data-slot="view-store-card-heading">
                        <h3 data-slot="view-store-card-title">{capability.name}</h3>
                        <div data-slot="view-store-card-meta">
                          <span data-slot="view-store-category">
                            {renderShortCategoryLabel(group)}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span
                            data-slot="view-store-status"
                            data-state={capability.enabled ? "enabled" : "unloaded"}
                          >
                            {capability.enabled ? <T>Enabled</T> : <T>Not loaded</T>}
                          </span>
                        </div>
                      </div>
                      <Switch
                        size="sm"
                        disabled={!onToggleViewCapability}
                        checked={capability.enabled}
                        aria-label={capability.name}
                        onCheckedChange={(checked) => handleToggle(capability.id, checked)}
                      />
                    </div>

                    <p data-slot="view-store-card-description">
                      {resolveDefaultDescription(capability)}
                    </p>

                    <div data-slot="view-store-card-footer">
                      <div data-slot="view-store-card-badges">
                        <Badge size="sm" variant="secondary">
                          {isBuiltIn ? <T>Built-in</T> : <T>On-demand</T>}
                        </Badge>
                        {capability.versionLabel ? (
                          <span data-slot="settings-mono-value">{capability.versionLabel}</span>
                        ) : null}
                      </div>
                    </div>
                  </motion.article>
                );
              })}
            </AnimatePresence>
          </div>
        )}
      </FormSection>

      {comingSoonPlugins.length > 0 ? (
        <FormSection
          title={<T>Coming soon</T>}
          description={
            <T>Planned workspace capabilities currently in development; toggles are disabled.</T>
          }
        >
          <div data-slot="view-store-coming-soon-grid">
            {comingSoonPlugins.map((capability) => {
              const IconComponent = resolveCapabilityIcon(capability);
              return (
                <article
                  key={capability.id}
                  data-slot="view-store-card"
                  data-coming-soon=""
                  data-plugin-id={capability.id}
                >
                  <div data-slot="view-store-card-header">
                    <span data-slot="view-store-icon-tile" aria-hidden="true">
                      <IconComponent size={17} weight="regular" />
                    </span>
                    <div data-slot="view-store-card-heading">
                      <h3 data-slot="view-store-card-title">{capability.name}</h3>
                    </div>
                    <Badge size="sm" variant="secondary">
                      <T>In development</T>
                    </Badge>
                  </div>
                  <p data-slot="view-store-card-description">
                    {resolveDefaultDescription(capability)}
                  </p>
                </article>
              );
            })}
          </div>
        </FormSection>
      ) : null}
    </>
  );
}

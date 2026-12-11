import { T, useGT, useMessages } from "gt-react";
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
import { VIEW_CATALOG_SPECS, type ViewCatalogSpec } from "./navigation/settingsNavigation";
import type {
  ViewCapabilityCategory,
  ViewCapabilityIconId,
  ViewCapabilityToggle,
} from "./settingsTypes";
import "./settings.css";

type GroupKey = "code-files" | "source-control" | "runtime";

const ICONS: Readonly<Record<ViewCapabilityIconId, Icon>> = {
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

const PATTERNS: ReadonlyArray<readonly [RegExp, keyof typeof VIEW_CATALOG_SPECS]> = [
  [/diff/, "diff"],
  [/^pr$|pull/, "pr"],
  [/^issue$|bug/, "issue"],
  [/git/, "git"],
  [/term|shell/, "terminal"],
  [/browser|preview|web/, "preview"],
  [/device|sim|mobile/, "device"],
  [/file|tree|doc/, "file"],
  [/workflow|auto/, "workflow"],
  [/search|find/, "observation"],
];

const CAT_GROUP: Partial<Record<ViewCapabilityCategory, GroupKey>> = {
  "code-files": "code-files",
  reading: "code-files",
  "source-control": "source-control",
  runtime: "runtime",
  preview: "runtime",
  workflow: "runtime",
};

const GROUP_LABELS: Record<GroupKey, ReactNode> = {
  "code-files": <T>Code &amp; Files</T>,
  "source-control": <T>Source Control</T>,
  runtime: <T>Runtime</T>,
};

const DESC_BY_KEY: Readonly<Record<string, ReactNode>> = {
  file: <T>Browse repository files, inspect code, and edit workspace documents.</T>,
  diff: <T>Review uncommitted changes, branch diffs, and line-by-line patches.</T>,
  git: (
    <T>Stage hunks and files, commit, amend, switch branches, cherry-pick, and manage worktrees.</T>
  ),
  pr: <T>Inspect project PRs, CI checks, review threads, and diffs.</T>,
  issue: <T>Browse project issue trackers, view threads, comment, and update status.</T>,
  terminal: <T>Interactive host shell scoped to the active project.</T>,
  preview: <T>Live interactive dev-server and web preview inside the workspace.</T>,
  workflow: (
    <T>
      Turn this on to create a workflow file when the host folder is empty, start an authorized run,
      and answer a waiting question with an optional reason. The plugin stays unloaded until you
      enable it.
    </T>
  ),
  device: <T>Discover devices on configured hosts and open interactive sessions.</T>,
};

const GRID = "grid grid-cols-[repeat(auto-fill,minmax(min(260px,100%),1fr))] gap-3";
const PILL =
  "inline-flex h-6.5 items-center rounded-(--ex-radius-pill) border border-(--ex-border) data-[active]:border-transparent px-2.75 text-(length:--ex-text-caption) font-medium text-(--ex-text-muted) transition-colors";
const CARD_CLS = [
  "group/card flex min-w-0 flex-col gap-2.5 rounded-(--ex-radius-card) bg-(--ex-well-bg) px-4 py-3.5",
  "transition-[background-color,box-shadow,opacity] not-data-[coming-soon]:hover:bg-(--ex-hover-fill-strong)",
  "data-[coming-soon]:border data-[coming-soon]:border-dashed data-[coming-soon]:border-(--ex-border)",
  "data-[coming-soon]:bg-transparent data-[coming-soon]:opacity-85 data-[enabled]:bg-(--ex-surface)",
  "data-[enabled]:shadow-(--ex-card-ring-shadow) data-[enabled]:hover:bg-(--ex-surface)",
].join(" ");

function resolveMeta(cap: ViewCapabilityToggle) {
  const key = PATTERNS.find(([p]) => p.test(cap.id.toLowerCase()))?.[1];
  const spec: ViewCatalogSpec | undefined =
    VIEW_CATALOG_SPECS[cap.id] ?? (key ? VIEW_CATALOG_SPECS[key] : undefined);
  return {
    IconComponent: cap.icon ? ICONS[cap.icon] : spec ? ICONS[spec[3]] : Layout,
    group:
      (cap.category && CAT_GROUP[cap.category]) ??
      (spec ? CAT_GROUP[spec[2]] : undefined) ??
      "runtime",
    descNode: DESC_BY_KEY[cap.id] ?? (key ? DESC_BY_KEY[key] : undefined),
    descMsg: spec?.[1],
  };
}

function PluginCard({
  cap,
  comingSoon,
  animated,
  transition,
  onToggle,
}: {
  readonly cap: ViewCapabilityToggle;
  readonly comingSoon?: boolean | undefined;
  readonly animated?: boolean | undefined;
  readonly transition?:
    | { readonly duration: number; readonly ease?: readonly [number, number, number, number] }
    | undefined;
  readonly onToggle?: ((checked: boolean) => void) | undefined;
}) {
  const tr = useMessages();
  const { IconComponent, group, descNode, descMsg } = resolveMeta(cap);
  const body = (
    <>
      <div className="flex min-w-0 items-center gap-2.5">
        <span
          className="inline-flex size-7.5 flex-none items-center justify-center rounded-(--ex-radius-pill) border-0 bg-(--ex-well-bg) text-(--ex-text-muted) group-data-[enabled]/card:text-(--ex-accent)"
          data-slot="view-store-icon-tile"
          aria-hidden="true"
        >
          <IconComponent size={17} weight="regular" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 className="m-0 truncate text-(length:--ex-text-ui) leading-(--ex-leading-ui) font-medium text-(--ex-text)">
            {cap.name}
          </h3>
          {!comingSoon ? (
            <div className="inline-flex items-center gap-1.25 text-(length:--ex-text-micro) leading-(--ex-leading-micro) text-(--ex-text-muted)">
              <span>{GROUP_LABELS[group]}</span>
              <span aria-hidden="true">·</span>
              <span
                className={
                  cap.enabled ? "font-medium text-(--ex-diff-add-fg)" : "text-(--ex-text-muted)"
                }
              >
                {cap.enabled ? <T>Enabled</T> : <T>Not loaded</T>}
              </span>
            </div>
          ) : null}
        </div>
        {comingSoon ? (
          <Badge size="sm" variant="secondary">
            <T>In development</T>
          </Badge>
        ) : (
          <Switch
            size="sm"
            disabled={!onToggle}
            checked={cap.enabled}
            aria-label={cap.name}
            onCheckedChange={onToggle}
          />
        )}
      </div>
      <p className="m-0 line-clamp-2 text-(length:--ex-text-caption) leading-(--ex-leading-caption) text-(--ex-text-muted)">
        {cap.description ??
          descNode ??
          (descMsg ? tr(descMsg) : <T>Optional panel that loads on demand in your spaces.</T>)}
      </p>
      {!comingSoon ? (
        <div className="mt-auto flex items-center justify-between gap-2 pt-1">
          <div className="inline-flex items-center gap-1.5">
            <Badge size="sm" variant="secondary">
              {cap.builtIn !== false ? <T>Built-in</T> : <T>On-demand</T>}
            </Badge>
            {cap.versionLabel ? (
              <span data-slot="settings-mono-value">{cap.versionLabel}</span>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );

  return (
    <motion.article
      layout={animated ?? false}
      initial={animated && !comingSoon ? { opacity: 0, scale: 0.985 } : false}
      animate={{ opacity: 1, scale: 1 }}
      exit={animated && !comingSoon ? { opacity: 0, scale: 0.985 } : { opacity: 1 }}
      {...(transition && !comingSoon ? { transition } : {})}
      className={CARD_CLS}
      data-slot="view-store-card"
      data-coming-soon={comingSoon ? "" : undefined}
      data-enabled={!comingSoon && cap.enabled ? "" : undefined}
      data-plugin-id={cap.id}
    >
      {body}
    </motion.article>
  );
}

export function ViewPluginCatalog({
  capabilities,
  onToggleViewCapability,
}: {
  readonly capabilities: ReadonlyArray<ViewCapabilityToggle>;
  readonly onToggleViewCapability?: ((capabilityId: string, enabled: boolean) => void) | undefined;
}) {
  const gt = useGT();
  const rm = useReducedMotion();
  const [status, setStatus] = useState<"all" | "enabled" | "available">("all");
  const [category, setCategory] = useState<"all" | GroupKey>("all");
  const [pinned, setPinned] = useState<ReadonlySet<string>>(() => new Set());

  const items = capabilities.filter((i) => i.disableable !== false);
  const optional = items.filter((i) => i.comingSoon !== true);
  const comingSoon = items.filter((i) => i.comingSoon === true);
  const enabledCount = optional.filter((i) => i.enabled).length;
  const filtered = optional.filter(
    (i) =>
      (category === "all" || resolveMeta(i).group === category) &&
      (pinned.has(i.id) ||
        (status === "enabled" ? i.enabled : status === "available" ? !i.enabled : true)),
  );

  const statusItems: ReadonlyArray<SegmentedControlItem<"all" | "enabled" | "available">> = [
    { id: "all", label: <T>All</T>, count: optional.length },
    { id: "enabled", label: <T>Enabled</T>, count: enabledCount },
    { id: "available", label: <T>Available</T>, count: optional.length - enabledCount },
  ];
  const categoryTabs: ReadonlyArray<readonly ["all" | GroupKey, ReactNode]> = [
    ["all", <T key="all">All categories</T>],
    ["code-files", <T key="code-files">Code &amp; Files</T>],
    ["source-control", <T key="source-control">Source Control &amp; Collaboration</T>],
    ["runtime", <T key="runtime">Environment &amp; Runtime</T>],
  ];
  const transition = rm ? { duration: 0 } : { duration: 0.18, ease: EXODUS_EASE_CRISP };

  return (
    <>
      <FormSection
        title={<T>Workspace plugins</T>}
        description={<T>Disabling a view unloads its UI without changing Bot permissions.</T>}
        action={
          optional.length > 0 ? (
            <SegmentedControl
              ariaLabel={gt("Filter view plugins")}
              items={statusItems}
              value={status}
              onValueChange={(n) => {
                setStatus(n);
                setPinned(new Set());
              }}
            />
          ) : undefined
        }
      >
        {optional.length > 0 ? (
          <div
            className="mb-3 flex flex-wrap items-center gap-1.5"
            role="tablist"
            aria-label={gt("Plugin categories")}
          >
            {categoryTabs.map(([id, label]) => {
              const active = category === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  className={PILL}
                  aria-selected={active}
                  data-slot="view-store-category-pill"
                  data-active={active ? "" : undefined}
                  onClick={() => {
                    setCategory(id);
                    setPinned(new Set());
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>
        ) : null}

        {optional.length === 0 || filtered.length === 0 ? (
          <InsetGroup>
            <FormRow
              label={
                optional.length === 0 ? (
                  <T>No configurable views</T>
                ) : status === "available" ? (
                  <T>All views are enabled</T>
                ) : (
                  <T>No views enabled</T>
                )
              }
              description={
                optional.length === 0 ? (
                  <T>Optional workspace plugins appear here.</T>
                ) : status === "available" ? (
                  <T>Switch back to All to manage enabled views.</T>
                ) : (
                  <T>Turn on a plugin in Available to load it in your spaces.</T>
                )
              }
            />
          </InsetGroup>
        ) : (
          <div className={GRID} data-slot="view-store-grid">
            <AnimatePresence initial={false} mode="popLayout">
              {filtered.map((cap) => (
                <PluginCard
                  key={cap.id}
                  cap={cap}
                  animated={!rm}
                  transition={transition}
                  onToggle={
                    onToggleViewCapability
                      ? (checked) => {
                          if (status !== "all") setPinned((c) => new Set(c).add(cap.id));
                          onToggleViewCapability(cap.id, checked);
                        }
                      : undefined
                  }
                />
              ))}
            </AnimatePresence>
          </div>
        )}
      </FormSection>

      {comingSoon.length > 0 ? (
        <FormSection
          title={<T>Coming soon</T>}
          description={
            <T>Planned workspace capabilities currently in development; toggles are disabled.</T>
          }
        >
          <div className={GRID}>
            {comingSoon.map((cap) => (
              <PluginCard key={cap.id} cap={cap} comingSoon />
            ))}
          </div>
        </FormSection>
      ) : null}
    </>
  );
}

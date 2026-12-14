import { T, useGT, useMessages } from "gt-react";
import { useId, useRef, useState } from "react";

import { FormSection } from "~/ui/form/FormSection";
import {
  Bug,
  BookOpen,
  Envelope,
  TreeStructure,
  CaretRight,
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
import { SegmentedControl, type SegmentedControlItem } from "~/ui/navigation/SegmentedControl";
import { Button } from "~/ui/primitives/button";
import { Badge } from "~/ui/primitives/badge";
import { Input } from "~/ui/primitives/input";
import { Switch } from "~/ui/primitives/switch";
import {
  BundledCapabilities,
  matchesCatalogTerms,
  matchHostCapabilities,
} from "./view-catalog/BundledCapabilities";
import { SettingsJumpTarget } from "./navigation/SettingsJumpTarget";
import { VIEW_CATALOG_SPECS } from "./navigation/settingsNavigation";
import type {
  CatalogDestinations,
  CatalogFilter,
  SpacesSettingsData,
  ViewCapabilityIconId,
  ViewCapabilityToggle,
} from "./settingsTypes";
import "./view-catalog/viewPluginCatalog.css";

export { BundledCapabilities } from "./view-catalog/BundledCapabilities";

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

type GroupKey = "files" | "git" | "environment" | "activity";

function groupFor(cap: ViewCapabilityToggle): GroupKey {
  const category = VIEW_CATALOG_SPECS[cap.id]?.[2] ?? cap.category;
  if (category === "source-control") return "git";
  if (category === "workflow" || cap.id === "observation") return "activity";
  if (category === "code-files" || category === "reading") return "files";
  return "environment";
}

function ViewRow({
  cap,
  description,
  onToggle,
}: {
  readonly cap: ViewCapabilityToggle;
  readonly description: string;
  readonly onToggle?: ((checked: boolean) => void) | undefined;
}) {
  const gt = useGT();
  const detailId = useId();
  const descriptionId = useId();
  const [open, setOpen] = useState(false);
  const icon = cap.icon ?? VIEW_CATALOG_SPECS[cap.id]?.[3];
  const ViewIcon = icon ? ICONS[icon] : Layout;
  const trigger = useRef<HTMLButtonElement>(null);
  const heading = (
    <>
      <span data-catalog-view-icon="" aria-hidden="true">
        <ViewIcon size={17} />
      </span>
      <span data-slot="view-label">
        <strong>
          {cap.name}
          {!open && (cap.builtIn === false || cap.versionLabel) && (
            <small>
              {" "}
              · {cap.builtIn === false ? <T>On-demand</T> : null} {cap.versionLabel}
            </small>
          )}
        </strong>
        <span id={descriptionId}>{description}</span>
      </span>
    </>
  );
  return (
    <article
      data-slot="view-store-card"
      data-coming-soon={cap.comingSoon ? "" : undefined}
      data-plugin-id={cap.id}
      data-open={open ? "" : undefined}
      data-enabled={cap.enabled && !cap.comingSoon ? "" : undefined}
      onKeyDown={(event) => {
        if (
          !open ||
          event.key !== "Escape" ||
          event.defaultPrevented ||
          event.repeat ||
          event.nativeEvent.isComposing
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }}
    >
      {cap.comingSoon ? (
        <>
          <div data-slot="view-summary">{heading}</div>
          <Badge size="sm" variant="secondary">
            <T>In development</T>
          </Badge>
        </>
      ) : (
        <>
          <button
            type="button"
            ref={trigger}
            data-slot="view-summary"
            aria-label={gt("Details for {view}", { view: cap.name })}
            aria-expanded={open}
            aria-controls={detailId}
            onClick={() => setOpen(!open)}
          >
            {heading}
            <CaretRight size={12} aria-hidden="true" />
          </button>
          <Switch
            size="sm"
            checked={cap.enabled}
            disabled={!onToggle}
            aria-label={cap.name}
            aria-describedby={descriptionId}
            onCheckedChange={onToggle}
          />
          <div id={detailId} data-slot="view-details" hidden={!open}>
            {open ? (
              <span>
                {cap.builtIn === false ? <T>On-demand</T> : <T>Built-in</T>} {cap.versionLabel}
              </span>
            ) : null}
            <span>{cap.enabled ? gt("Enabled in all spaces") : gt("Disabled in all spaces")}</span>
            <p>{gt("This switch controls the view, not which files or tools a Bot can use.")}</p>
          </div>
        </>
      )}
    </article>
  );
}

type Status = CatalogFilter["status"];

function relatedCapabilities(
  { open, skills }: CatalogDestinations,
  terms: readonly string[],
  gt: ReturnType<typeof useGT>,
) {
  const skillMatches = skills?.installed?.filter((item) =>
    matchesCatalogTerms(terms, [item.name, item.description, item.release]),
  );
  const skillsLabel = skills?.title;
  const accountsLabel = gt("External accounts");
  const toolsLabel = gt("External MCP services");
  const showSkills =
    skills &&
    (matchesCatalogTerms(terms, [skillsLabel, "skills SKILL.md 技能 邻伴 安装"]) ||
      Boolean(skillMatches?.length));
  const showAccounts = matchesCatalogTerms(terms, [
    accountsLabel,
    "Gmail IMAP Google Calendar 账号 邮件 日历",
  ]);
  const showTools = matchesCatalogTerms(terms, [
    toolsLabel,
    "MCP tools permissions 工具 授权 权限",
  ]);
  if (!showSkills && !showAccounts && !showTools) return null;
  const entries = [
    {
      visible: showSkills,
      id: "skills",
      label: skillsLabel,
      description:
        terms.length && skillMatches?.length
          ? skillMatches
              .slice(0, 2)
              .map((skill) => skill.name)
              .join(" · ") + (skillMatches.length > 2 ? " …" : "")
          : skills?.installed
            ? gt("{count} installed on this host", { count: skills.installed.length })
            : gt("Manage by neighbor"),
      icon: BookOpen,
      navigate: () => open("extensions"),
    },
    {
      visible: showAccounts,
      id: "accounts",
      label: accountsLabel,
      description: gt("Mail and calendars"),
      icon: Envelope,
      navigate: () => open("observation"),
    },
    {
      visible: showTools,
      id: "tools",
      label: toolsLabel,
      description: gt("Service checks and Bot permissions"),
      icon: TreeStructure,
      navigate: () => open("observation", "external-mcp"),
    },
  ];
  const title = gt("Related settings");
  return (
    <aside aria-label={title} data-catalog-related="">
      <h3>{title}</h3>
      <div data-slot="catalog-destinations">
        {entries
          .filter((entry) => entry.visible)
          .map(({ id, label, description, icon: EntryIcon, navigate }) => (
            <button key={id} type="button" onClick={navigate}>
              <EntryIcon size={17} aria-hidden="true" />
              <span>
                <strong>{label}</strong>
                {description}
              </span>
              <CaretRight size={12} aria-hidden="true" />
            </button>
          ))}
      </div>
    </aside>
  );
}

function CatalogScope({ enabled, total }: { readonly enabled: number; readonly total: number }) {
  const gt = useGT();
  return (
    <div data-catalog-scope="">
      <svg aria-hidden="true" viewBox="0 0 84 54" fill="none">
        <rect x="4" y="4" width="66" height="38" rx="6" data-catalog-outline="" />
        <rect
          x="14"
          y="11"
          width="66"
          height="38"
          rx="6"
          data-catalog-paper=""
          data-catalog-outline=""
        />
        <path d="M33 12v36m28-36v36" data-catalog-outline="" />
        <path d="M21 28h5m13-8h16m-16 8h11m-11 8h14m14-11h7m-7 8h7" data-catalog-outline="" />
      </svg>
      <span data-catalog-ratio="" role="status" aria-atomic="true">
        {gt("{enabled} of {total} enabled", { enabled, total })}
        <span data-catalog-meter="" aria-hidden="true">
          <span style={{ inlineSize: `${(100 * enabled) / total}%` }} />
        </span>
      </span>
    </div>
  );
}

export function ViewPluginCatalog({
  capabilities,
  onToggleViewCapability,
  destinations,
  bundle,
}: {
  readonly capabilities: ReadonlyArray<ViewCapabilityToggle>;
  readonly onToggleViewCapability?: ((capabilityId: string, enabled: boolean) => void) | undefined;
  readonly destinations?: CatalogDestinations | undefined;
  readonly bundle?: SpacesSettingsData["hostBundle"];
}) {
  const gt = useGT();
  const tr = useMessages();
  const local = useState<CatalogFilter>({ query: "", status: "all" });
  const [{ query, status }, setFilter] = destinations?.filter ?? local;
  const [pinned, setPinned] = useState<ReadonlySet<string>>(() => new Set());
  const searchRef = useRef<HTMLInputElement>(null);
  const groups: ReadonlyArray<readonly [GroupKey, string, Icon]> = [
    ["files", gt("Read and edit"), BookOpen],
    ["git", gt("Review and submit changes"), GitBranch],
    ["environment", gt("Run and preview"), TerminalWindow],
    ["activity", gt("Follow automated work"), FlowArrow],
  ];
  const terms = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  const configurable = capabilities.filter((cap) => cap.disableable !== false);
  const total = configurable.filter((cap) => !cap.comingSoon).length;
  const totalEnabled = configurable.filter((cap) => !cap.comingSoon && cap.enabled).length;
  const items = configurable.flatMap((cap) => {
    const spec = VIEW_CATALOG_SPECS[cap.id];
    const description =
      cap.description ??
      (spec ? tr(spec[1]) : gt("Optional panel that loads on demand in your spaces."));
    const group = groupFor(cap);
    const groupName = groups.find(([key]) => key === group)?.[1];
    return matchesCatalogTerms(terms, [cap.name, cap.id, description, groupName, cap.versionLabel])
      ? [{ cap, description, group }]
      : [];
  });
  const optional = items.filter(({ cap }) => !cap.comingSoon);
  const comingSoon = items.filter(({ cap }) => cap.comingSoon);
  const enabledCount = optional.filter(({ cap }) => cap.enabled).length;
  const filtered = optional.filter(
    ({ cap }) => status === "all" || pinned.has(cap.id) || cap.enabled === (status === "enabled"),
  );
  const visibleGroups = groups.flatMap(([key, title, icon]) => {
    const views = filtered.filter((item) => item.group === key);
    return views.length ? [{ key, title, icon, views }] : [];
  });
  const statusItems: ReadonlyArray<SegmentedControlItem<Status>> = [
    { id: "all", label: <T>All</T>, count: optional.length },
    { id: "enabled", label: <T>Enabled</T>, count: enabledCount },
    { id: "available", label: gt("Disabled"), count: optional.length - enabledCount },
  ];
  const related = destinations && relatedCapabilities(destinations, terms, gt);
  const host = bundle && matchHostCapabilities(bundle, terms, gt);
  const otherMatches =
    terms.length > 0 &&
    !optional.length &&
    (Boolean(related) || Boolean(host?.matches.length) || comingSoon.length > 0);
  const search = (next: string, scope: Status = status) => {
    setFilter({ query: next, status: scope });
    setPinned(new Set());
  };

  return (
    <>
      <FormSection
        data-view-catalog=""
        title={
          <SettingsJumpTarget id="view-catalog">{gt("Views in all spaces")}</SettingsJumpTarget>
        }
        description={gt(
          "Enable a view to use it across spaces. Turning it off stops the view without changing Bot permissions.",
        )}
        action={total ? <CatalogScope enabled={totalEnabled} total={total} /> : undefined}
      >
        <div data-slot="catalog-toolbar">
          <div data-catalog-search="">
            <MagnifyingGlass size={16} aria-hidden="true" />
            <Input
              ref={searchRef}
              unstyled
              size="sm"
              type="search"
              aria-label={gt("Search capabilities or access")}
              placeholder={
                destinations ? gt("Search views, skills or connections") : gt("Search views")
              }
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
          {total > 0 && (
            <SegmentedControl
              variant="text"
              ariaLabel={gt("Filter workspace views")}
              items={statusItems}
              value={status}
              onValueChange={(next) => search(query, next)}
            />
          )}
        </div>
        {otherMatches ? null : !filtered.length ? (
          <div data-slot="catalog-empty">
            <div data-catalog-empty-mark="" aria-hidden="true">
              {terms.length ? <MagnifyingGlass size={23} /> : <Layout size={23} />}
            </div>
            <p role="status">
              {!optional.length ? (
                terms.length ? (
                  gt("No matching views")
                ) : (
                  <T>No configurable views</T>
                )
              ) : status === "available" ? (
                <T>All views are enabled</T>
              ) : (
                <T>No views enabled</T>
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
          <div data-slot="view-store-groups" key={status}>
            {visibleGroups.map(({ key, title, icon: GroupIcon, views }, index) => (
              <details
                key={key}
                data-catalog-group={key}
                open={terms.length > 0 || status !== "all" || optional.length <= 6 || index === 0}
              >
                <summary>
                  <span data-catalog-group-icon="" aria-hidden="true">
                    <GroupIcon size={18} />
                  </span>
                  <span data-catalog-group-text="">
                    <span>{title}</span>
                    <span data-slot="view-group-preview">
                      {views.map(({ cap }) => cap.name).join(" · ")}
                    </span>
                  </span>
                  {status === "all" ? (
                    <small>
                      {gt("{enabled} of {total} enabled", {
                        enabled: views.filter(({ cap }) => cap.enabled).length,
                        total: views.length,
                      })}
                    </small>
                  ) : null}
                  <CaretRight data-catalog-caret="" size={12} aria-hidden="true" />
                </summary>
                <div data-slot="view-store-grid">
                  {views.map(({ cap, description }) => (
                    <ViewRow
                      key={cap.id}
                      cap={cap}
                      description={description}
                      onToggle={
                        onToggleViewCapability
                          ? (checked) => {
                              if (status !== "all")
                                setPinned((previous) => new Set(previous).add(cap.id));
                              onToggleViewCapability(cap.id, checked);
                            }
                          : undefined
                      }
                    />
                  ))}
                </div>
              </details>
            ))}
          </div>
        )}
        {related}
      </FormSection>
      {comingSoon.length ? (
        <FormSection data-view-catalog-planned="" title={<T>Coming soon</T>}>
          {comingSoon.map(({ cap, description }) => (
            <ViewRow key={cap.id} cap={cap} description={description} />
          ))}
        </FormSection>
      ) : null}
      {bundle && host && (!terms.length || host.matches.length > 0) && (
        <BundledCapabilities bundle={bundle} filtered={host} />
      )}
    </>
  );
}

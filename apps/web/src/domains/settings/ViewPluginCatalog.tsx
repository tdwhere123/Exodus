import { T, useGT, useMessages } from "gt-react";
import { useId, useState, useRef } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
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
import { SettingsJumpTarget } from "./navigation/SettingsJumpTarget";
import { Badge } from "~/ui/primitives/badge";
import { Input } from "~/ui/primitives/input";
import { Switch } from "~/ui/primitives/switch";
import { VIEW_CATALOG_SPECS } from "./navigation/settingsNavigation";
import type {
  CatalogDestinations,
  CatalogFilter,
  SpacesSettingsData,
  ViewCapabilityIconId,
  ViewCapabilityToggle,
} from "./settingsTypes";
import "./settings.css";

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
      <ViewIcon size={19} aria-hidden="true" />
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
      onKeyDown={(event) => {
        if (!open || event.key !== "Escape" || event.defaultPrevented) return;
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

function matchesTerms(terms: readonly string[], values: readonly (string | undefined)[]) {
  const text = values.join(" ").toLowerCase();
  return terms.every((term) => text.includes(term));
}

function relatedCapabilities(
  { open, skills }: CatalogDestinations,
  terms: readonly string[],
  gt: ReturnType<typeof useGT>,
) {
  const skillMatches = skills?.installed?.filter((item) =>
    matchesTerms(terms, [item.name, item.description, item.release]),
  );
  const skillsLabel = skills?.title;
  const accountsLabel = gt("External accounts");
  const toolsLabel = gt("External MCP services");
  const showSkills =
    skills &&
    (matchesTerms(terms, [skillsLabel, "skills SKILL.md 技能 邻伴 安装"]) ||
      Boolean(skillMatches?.length));
  const showAccounts = matchesTerms(terms, [
    accountsLabel,
    "Gmail IMAP Google Calendar 账号 邮件 日历",
  ]);
  const showTools = matchesTerms(terms, [toolsLabel, "MCP tools permissions 工具 授权 权限"]);
  if (!showSkills && !showAccounts && !showTools) return null;
  return (
    <div data-slot="catalog-destinations">
      {showSkills && (
        <button type="button" onClick={() => open("extensions")}>
          <BookOpen size={17} aria-hidden="true" />
          <span>
            <strong>{skillsLabel}</strong>
            {terms.length && skillMatches?.length
              ? skillMatches
                  .slice(0, 2)
                  .map((skill) => skill.name)
                  .join(" · ") + (skillMatches.length > 2 ? " …" : "")
              : skills?.installed
                ? gt("{count} installed on this host", { count: skills.installed.length })
                : gt("Manage by neighbor")}
          </span>
          <CaretRight size={12} aria-hidden="true" />
        </button>
      )}
      {showAccounts && (
        <button type="button" onClick={() => open("observation")}>
          <Envelope size={17} aria-hidden="true" />
          <span>
            <strong>{accountsLabel}</strong>
            {gt("Mail and calendars")}
          </span>
          <CaretRight size={12} aria-hidden="true" />
        </button>
      )}
      {showTools && (
        <button type="button" onClick={() => open("observation", "external-mcp")}>
          <TreeStructure size={17} aria-hidden="true" />
          <span>
            <strong>{toolsLabel}</strong>
            {gt("Service checks and Bot permissions")}
          </span>
          <CaretRight size={12} aria-hidden="true" />
        </button>
      )}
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
  const groups: readonly [GroupKey, string][] = [
    ["files", gt("Read and edit")],
    ["git", gt("Review and submit changes")],
    ["environment", gt("Run and preview")],
    ["activity", gt("Follow automated work")],
  ];
  const terms = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  const items = capabilities
    .filter((i) => i.disableable !== false)
    .flatMap((cap) => {
      const spec = VIEW_CATALOG_SPECS[cap.id];
      const description =
        cap.description ??
        (spec ? tr(spec[1]) : gt("Optional panel that loads on demand in your spaces."));
      const group = groupFor(cap);
      const groupName = groups.find(([key]) => key === group)?.[1];
      return matchesTerms(terms, [cap.name, cap.id, description, groupName, cap.versionLabel])
        ? [{ cap, description, group }]
        : [];
    });
  const optional = items.filter(({ cap }) => !cap.comingSoon);
  const comingSoon = items.filter(({ cap }) => cap.comingSoon);
  const enabledCount = optional.filter(({ cap }) => cap.enabled).length;
  const filtered = optional.filter(
    ({ cap }) => status === "all" || pinned.has(cap.id) || cap.enabled === (status === "enabled"),
  );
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
        title={
          <SettingsJumpTarget id="view-catalog">{gt("Views in all spaces")}</SettingsJumpTarget>
        }
        description={gt(
          "Enable a view to use it across spaces. Turning it off stops the view without changing Bot permissions.",
        )}
      >
        <div data-slot="catalog-toolbar">
          <Input
            size="sm"
            type="search"
            aria-label={gt("Search capabilities or access")}
            placeholder={
              destinations ? gt("Search views, skills or connections") : gt("Search views")
            }
            value={query}
            onChange={(event) => search(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && query && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.stopPropagation();
                search("");
              }
            }}
          />
          {optional.length > 0 && (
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
          <div role="status" data-slot="catalog-empty">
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
            {terms.length > 0 || status !== "all" ? (
              <Button size="xs" variant="ghost-muted" onClick={() => search("", "all")}>
                <T>Clear filter</T>
              </Button>
            ) : null}
          </div>
        ) : (
          <div data-slot="view-store-groups" key={status}>
            {groups.map(([key, title]) => {
              const views = filtered.filter((item) => item.group === key);
              if (!views.length) return null;
              return (
                <details
                  key={key}
                  open={
                    terms.length > 0 ||
                    status !== "all" ||
                    optional.length <= 6 ||
                    filtered[0]?.group === key
                  }
                >
                  <summary>
                    <CaretRight size={12} aria-hidden="true" />
                    <span>{title}</span>
                    <span data-slot="view-group-preview">
                      {views.map(({ cap }) => cap.name).join(" · ")}
                    </span>
                    {status === "all" ? (
                      <small>
                        {gt("{enabled} of {total} enabled", {
                          enabled: views.filter(({ cap }) => cap.enabled).length,
                          total: views.length,
                        })}
                      </small>
                    ) : null}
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
              );
            })}
          </div>
        )}
        {related}
      </FormSection>
      {comingSoon.length ? (
        <FormSection title={<T>Coming soon</T>}>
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

type HostBundle = NonNullable<SpacesSettingsData["hostBundle"]>;

function matchHostCapabilities(
  bundle: HostBundle,
  terms: readonly string[],
  gt: ReturnType<typeof useGT>,
) {
  const accessLabels: Record<(typeof bundle.apps)[number]["access"][number], string> = {
    attachments: gt("Attachments"),
    audio: gt("Audio"),
    browser: gt("Browser"),
    devices: gt("Devices"),
    files: gt("Files"),
    network: gt("Network"),
    processes: gt("Processes"),
    triggers: gt("Workflow triggers"),
  };
  const names = new Map([
    ["documents", gt("Document text extraction")],
    ["speech", gt("Speech recognition and synthesis")],
    ["device", gt("Device management")],
    ["terminal", gt("Terminal")],
    ["preview", gt("Browser preview")],
    ["workspace-files", gt("Workspace files")],
    ["source-control", gt("Source control")],
    ["workflow", gt("Workflows")],
  ]);
  const matches = bundle.apps.filter((app) =>
    matchesTerms(terms, [
      names.get(app.id),
      app.id,
      app.description,
      ...app.access,
      ...app.access.map((resource) => accessLabels[resource]),
    ]),
  );
  return { matches, accessLabels, names, searched: terms.length > 0 };
}

export function BundledCapabilities({
  bundle,
  filtered,
}: {
  readonly bundle: HostBundle;
  readonly filtered?: ReturnType<typeof matchHostCapabilities>;
}) {
  const gt = useGT();
  const [search, setSearch] = useState("");
  const { matches, accessLabels, names, searched } =
    filtered ??
    matchHostCapabilities(bundle, search.toLowerCase().split(/\s+/u).filter(Boolean), gt);
  return (
    <FormSection
      title={gt("Built into {host}", { host: bundle.label })}
      description={gt(
        "Included with host version {version}. These capabilities update with the host, cannot be removed separately and do not grant access to neighbors.",
        { version: bundle.version },
      )}
    >
      {bundle.apps.length === 0 ? (
        <FormRow label={gt("No built-in capabilities reported")} />
      ) : (
        <div data-slot="view-store-groups">
          <details open={Boolean(filtered && searched)}>
            <summary>
              <CaretRight size={12} aria-hidden="true" />
              <span>{gt("Capabilities and access")}</span>
              <span data-slot="view-group-preview">
                {matches.map((app) => names.get(app.id) ?? app.description).join(" · ")}
              </span>
              <small aria-live="polite">
                {searched ? `${matches.length}/${bundle.apps.length}` : bundle.apps.length}
              </small>
            </summary>
            <div className="grid gap-2">
              {!filtered && (
                <Input
                  size="sm"
                  type="search"
                  aria-label={gt("Search capabilities or access")}
                  placeholder={gt("Search capabilities or access")}
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              )}
              {matches.length === 0 ? (
                <p role="status">{gt("No matching built-in capabilities")}</p>
              ) : (
                <InsetGroup>
                  {matches.map((app) => (
                    <FormRow
                      key={app.id}
                      label={names.get(app.id) ?? app.description}
                      description={gt("May use: {resources}", {
                        resources: app.access.map((key) => accessLabels[key]).join(" · "),
                      })}
                    />
                  ))}
                </InsetGroup>
              )}
            </div>
          </details>
        </div>
      )}
    </FormSection>
  );
}

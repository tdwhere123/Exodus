import { T, useGT, useMessages } from "gt-react";
import { useId, useState } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import {
  Bug,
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
import { Badge } from "~/ui/primitives/badge";
import { Input } from "~/ui/primitives/input";
import { Switch } from "~/ui/primitives/switch";
import { VIEW_CATALOG_SPECS } from "./navigation/settingsNavigation";
import type {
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
  onToggle,
}: {
  readonly cap: ViewCapabilityToggle;
  readonly onToggle?: ((checked: boolean) => void) | undefined;
}) {
  const tr = useMessages();
  const descriptionId = useId();
  const spec = VIEW_CATALOG_SPECS[cap.id];
  const icon = cap.icon ?? spec?.[3];
  const ViewIcon = icon ? ICONS[icon] : Layout;
  return (
    <article
      data-slot="view-store-card"
      data-coming-soon={cap.comingSoon ? "" : undefined}
      data-plugin-id={cap.id}
    >
      <ViewIcon size={15} aria-hidden="true" />
      <div className="min-w-0">
        <h4>
          {cap.name}
          {!cap.comingSoon && (cap.builtIn === false || cap.versionLabel) ? (
            <small>
              {cap.builtIn === false ? <T>On-demand</T> : <T>Built-in</T>} {cap.versionLabel}
            </small>
          ) : null}
        </h4>
        <p id={descriptionId}>
          {cap.description ??
            (spec ? tr(spec[1]) : <T>Optional panel that loads on demand in your spaces.</T>)}
        </p>
      </div>
      {cap.comingSoon ? (
        <Badge size="sm" variant="secondary">
          <T>In development</T>
        </Badge>
      ) : (
        <Switch
          size="sm"
          checked={cap.enabled}
          disabled={!onToggle}
          aria-label={cap.name}
          aria-describedby={descriptionId}
          onCheckedChange={onToggle}
        />
      )}
    </article>
  );
}

type Status = "all" | "enabled" | "available";

export function ViewPluginCatalog({
  capabilities,
  onToggleViewCapability,
}: {
  readonly capabilities: ReadonlyArray<ViewCapabilityToggle>;
  readonly onToggleViewCapability?: ((capabilityId: string, enabled: boolean) => void) | undefined;
}) {
  const gt = useGT();
  const [status, setStatus] = useState<Status>("all");
  const [pinned, setPinned] = useState<ReadonlySet<string>>(() => new Set());
  const items = capabilities.filter((i) => i.disableable !== false);
  const optional = items.filter((i) => !i.comingSoon);
  const comingSoon = items.filter((i) => i.comingSoon);
  const enabledCount = optional.filter((i) => i.enabled).length;
  const filtered = optional.filter(
    (i) => status === "all" || pinned.has(i.id) || i.enabled === (status === "enabled"),
  );
  const statusItems: ReadonlyArray<SegmentedControlItem<Status>> = [
    { id: "all", label: <T>All</T>, count: optional.length },
    { id: "enabled", label: <T>Enabled</T>, count: enabledCount },
    { id: "available", label: gt("Disabled"), count: optional.length - enabledCount },
  ];
  const groups: readonly [GroupKey, string][] = [
    ["files", gt("Read and edit")],
    ["git", gt("Review and submit changes")],
    ["environment", gt("Run and preview")],
    ["activity", gt("Follow automated work")],
  ];

  return (
    <>
      <FormSection
        title={gt("Views in all spaces")}
        description={gt(
          "Enable a view to use it across spaces. Turning it off stops the view without changing Bot permissions.",
        )}
        action={
          optional.length > 0 ? (
            <SegmentedControl
              variant="text"
              ariaLabel={gt("Filter workspace views")}
              items={statusItems}
              value={status}
              onValueChange={(next) => {
                setStatus(next);
                setPinned(new Set());
              }}
            />
          ) : undefined
        }
      >
        {!filtered.length ? (
          <InsetGroup>
            <FormRow
              label={
                !optional.length ? (
                  <T>No configurable views</T>
                ) : status === "available" ? (
                  <T>All views are enabled</T>
                ) : (
                  <T>No views enabled</T>
                )
              }
            />
          </InsetGroup>
        ) : (
          <div data-slot="view-store-groups" key={status}>
            {groups.map(([key, title]) => {
              const views = filtered.filter((cap) => groupFor(cap) === key);
              if (!views.length) return null;
              return (
                <details
                  key={key}
                  open={status !== "all" || optional.length <= 6 || groupFor(filtered[0]!) === key}
                >
                  <summary>
                    <CaretRight size={12} aria-hidden="true" />
                    <span>{title}</span>
                    <span data-slot="view-group-preview">
                      {views.map((view) => view.name).join(" · ")}
                    </span>
                    {status === "all" ? (
                      <small>
                        {gt("{enabled} of {total} enabled", {
                          enabled: views.filter((view) => view.enabled).length,
                          total: views.length,
                        })}
                      </small>
                    ) : null}
                  </summary>
                  {views.map((cap) => (
                    <ViewRow
                      key={cap.id}
                      cap={cap}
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
                </details>
              );
            })}
          </div>
        )}
      </FormSection>
      {comingSoon.length ? (
        <FormSection title={<T>Coming soon</T>}>
          {comingSoon.map((cap) => (
            <ViewRow key={cap.id} cap={cap} />
          ))}
        </FormSection>
      ) : null}
    </>
  );
}

export function BundledCapabilities({
  bundle,
}: {
  readonly bundle: NonNullable<SpacesSettingsData["hostBundle"]>;
}) {
  const gt = useGT();
  const [search, setSearch] = useState("");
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
  const terms = search.toLowerCase().split(/\s+/u).filter(Boolean);
  const matches = bundle.apps.filter((app) => {
    const text = [
      names.get(app.id),
      app.id,
      app.description,
      ...app.access,
      ...app.access.map((resource) => accessLabels[resource]),
    ]
      .join(" ")
      .toLowerCase();
    return terms.every((term) => text.includes(term));
  });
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
          <details>
            <summary>
              <CaretRight size={12} aria-hidden="true" />
              <span>{gt("Capabilities and access")}</span>
              <span data-slot="view-group-preview">
                {matches.map((app) => names.get(app.id) ?? app.description).join(" · ")}
              </span>
              <small aria-live="polite">
                {terms.length ? `${matches.length}/${bundle.apps.length}` : bundle.apps.length}
              </small>
            </summary>
            <div className="grid gap-2">
              <Input
                size="sm"
                type="search"
                aria-label={gt("Search capabilities or access")}
                placeholder={gt("Search capabilities or access")}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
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

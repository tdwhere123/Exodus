import { T, useGT } from "gt-react";
import { useState, type ReactNode } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import {
  DeviceMobile,
  Files,
  FlowArrow,
  GitBranch,
  Globe,
  Layout,
  MagnifyingGlass,
  TerminalWindow,
  type Icon,
} from "~/ui/icons";
import { SegmentedControl, type SegmentedControlItem } from "~/ui/navigation/SegmentedControl";
import { Badge } from "~/ui/primitives/badge";
import { Switch } from "~/ui/primitives/switch";
import type {
  ViewCapabilityCategory,
  ViewCapabilityIconId,
  ViewCapabilityToggle,
} from "./settingsTypes";
import "./settings.css";

type CatalogFilter = "all" | "enabled" | "available";

export interface ViewPluginCatalogProps {
  readonly capabilities: ReadonlyArray<ViewCapabilityToggle>;
  readonly onToggleViewCapability?: ((capabilityId: string, enabled: boolean) => void) | undefined;
}

const iconByKind: Readonly<Record<ViewCapabilityIconId, Icon>> = {
  git: GitBranch,
  terminal: TerminalWindow,
  browser: Globe,
  device: DeviceMobile,
  files: Files,
  workflow: FlowArrow,
  search: MagnifyingGlass,
};

function resolveCapabilityIcon(capability: ViewCapabilityToggle): Icon {
  if (capability.icon) return iconByKind[capability.icon];
  const normalized = capability.id.toLowerCase();
  if (normalized.includes("git") || normalized.includes("diff")) return GitBranch;
  if (normalized.includes("term") || normalized.includes("shell")) return TerminalWindow;
  if (
    normalized.includes("browser") ||
    normalized.includes("preview") ||
    normalized.includes("web")
  )
    return Globe;
  if (normalized.includes("device") || normalized.includes("sim") || normalized.includes("mobile"))
    return DeviceMobile;
  if (normalized.includes("file") || normalized.includes("tree") || normalized.includes("doc"))
    return Files;
  if (normalized.includes("workflow") || normalized.includes("auto")) return FlowArrow;
  if (normalized.includes("search") || normalized.includes("find")) return MagnifyingGlass;
  return Layout;
}

function inferCategory(capability: ViewCapabilityToggle): ViewCapabilityCategory {
  if (capability.category) return capability.category;
  const normalized = capability.id.toLowerCase();
  if (
    normalized.includes("browser") ||
    normalized.includes("preview") ||
    normalized.includes("device")
  ) {
    return "preview";
  }
  if (normalized.includes("workflow") || normalized.includes("auto")) {
    return "workflow";
  }
  if (normalized.includes("read") || normalized.includes("note") || normalized.includes("doc")) {
    return "reading";
  }
  return "engineering";
}

function renderCategoryLabel(category: ViewCapabilityCategory): ReactNode {
  switch (category) {
    case "engineering":
      return <T>Engineering</T>;
    case "preview":
      return <T>Preview</T>;
    case "workflow":
      return <T>Workflow</T>;
    case "reading":
      return <T>Reading</T>;
  }
}

function resolveDefaultDescription(capability: ViewCapabilityToggle): ReactNode {
  if (capability.description) return capability.description;
  const normalized = capability.id.toLowerCase();
  if (normalized.includes("git")) {
    return <T>Inspect local changes, commit history, and isolated workspace copies.</T>;
  }
  if (normalized.includes("term")) {
    return <T>Run interactive shell sessions inside the attached project folder.</T>;
  }
  if (normalized.includes("browser") || normalized.includes("preview")) {
    return <T>Preview local dev servers and web pages beside active conversations.</T>;
  }
  if (normalized.includes("device")) {
    return <T>Inspect and control connected simulators and mobile devices.</T>;
  }
  if (normalized.includes("file")) {
    return <T>Browse project folders and read documents alongside chat.</T>;
  }
  return <T>Optional workspace panel that loads on demand inside any space.</T>;
}

export function ViewPluginCatalog({
  capabilities,
  onToggleViewCapability,
}: ViewPluginCatalogProps) {
  const gt = useGT();
  const [filter, setFilter] = useState<CatalogFilter>("all");

  const enabledCount = capabilities.filter((item) => item.enabled).length;
  const availableCount = capabilities.length - enabledCount;
  const filtered = capabilities.filter((item) => {
    if (filter === "enabled") return item.enabled;
    if (filter === "available") return !item.enabled;
    return true;
  });

  const filterItems: ReadonlyArray<SegmentedControlItem<CatalogFilter>> = [
    { id: "all", label: <T>All</T>, count: capabilities.length },
    { id: "enabled", label: <T>Enabled</T>, count: enabledCount },
    { id: "available", label: <T>Available</T>, count: availableCount },
  ];

  return (
    <FormSection
      title={<T>View capabilities</T>}
      description={<T>Disabling a view unloads its UI without changing Bot permissions.</T>}
      action={
        capabilities.length > 0 ? (
          <SegmentedControl
            ariaLabel={gt("Filter view plugins")}
            items={filterItems}
            value={filter}
            onValueChange={setFilter}
          />
        ) : undefined
      }
    >
      {capabilities.length === 0 ? (
        <InsetGroup>
          <FormRow
            label={<T>No configurable views</T>}
            description={<T>Enabled workspace panels appear here.</T>}
          />
        </InsetGroup>
      ) : filtered.length === 0 ? (
        <InsetGroup>
          <FormRow
            label={filter === "available" ? <T>All views are enabled</T> : <T>No views enabled</T>}
            description={
              filter === "available" ? (
                <T>Switch back to All to inspect or unload active view plugins.</T>
              ) : (
                <T>Enable a view from Available to load its panel in your spaces.</T>
              )
            }
          />
        </InsetGroup>
      ) : (
        <div data-slot="view-store-grid">
          {filtered.map((capability) => {
            const IconComponent = resolveCapabilityIcon(capability);
            const category = inferCategory(capability);
            const isBuiltIn = capability.builtIn !== false;

            return (
              <article
                key={capability.id}
                data-slot="view-store-card"
                data-enabled={capability.enabled ? "" : undefined}
              >
                <div data-slot="view-store-card-header">
                  <span data-slot="view-store-icon-tile" aria-hidden="true">
                    <IconComponent size={18} weight={capability.enabled ? "duotone" : "regular"} />
                  </span>
                  <div data-slot="view-store-card-heading">
                    <h3 data-slot="view-store-card-title">{capability.name}</h3>
                    <div data-slot="view-store-card-meta">
                      <span data-slot="view-store-category">{renderCategoryLabel(category)}</span>
                      <span aria-hidden="true">·</span>
                      <span
                        data-slot="view-store-status"
                        data-state={capability.enabled ? "enabled" : "unloaded"}
                      >
                        {capability.enabled ? <T>Enabled</T> : <T>Not loaded</T>}
                      </span>
                    </div>
                  </div>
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
                  <Switch
                    disabled={!onToggleViewCapability || capability.disableable === false}
                    checked={capability.enabled}
                    aria-label={capability.name}
                    onCheckedChange={(checked) => onToggleViewCapability?.(capability.id, checked)}
                  />
                </div>
              </article>
            );
          })}
        </div>
      )}
    </FormSection>
  );
}

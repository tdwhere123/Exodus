import { useGT } from "gt-react";
import { useState } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { CaretRight } from "~/ui/icons";
import { Input } from "~/ui/primitives/input";
import type { SpacesSettingsData } from "../settingsTypes";
import "./viewPluginCatalog.css";

export function matchesCatalogTerms(
  terms: readonly string[],
  values: readonly (string | undefined)[],
) {
  const text = values.join(" ").toLowerCase();
  return terms.every((term) => text.includes(term));
}

type HostBundle = NonNullable<SpacesSettingsData["hostBundle"]>;

export function matchHostCapabilities(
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
    matchesCatalogTerms(terms, [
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
      data-view-catalog-host=""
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

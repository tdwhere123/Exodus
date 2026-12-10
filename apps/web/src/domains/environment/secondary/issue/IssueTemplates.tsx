import type { IssueTemplate, IssueTemplateList } from "@exodus/contracts/workspace";
import { T, useGT } from "gt-react";
import { useState } from "react";

import type { EnvironmentQueryView } from "~/rpc/environmentQuery";
import { Button } from "~/ui/primitives/button";
import { WorkbenchQueryFeedback } from "../WorkbenchControls";

export function IssueTemplates({
  query,
  disabled,
  onSelect,
}: {
  readonly query: EnvironmentQueryView<IssueTemplateList>;
  readonly disabled: boolean;
  readonly onSelect: (template: IssueTemplate) => void;
}) {
  const gt = useGT();
  const [selected, setSelected] = useState("");
  const templates = query.isSuccess ? (query.data?.templates ?? []) : [];
  const template = templates.find((entry) => entry.key === selected);
  return (
    <div className="flex flex-col gap-2">
      <WorkbenchQueryFeedback query={query} />
      {templates.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2">
            <T>Issue template</T>
            <select
              data-slot="issue-create-scope-select"
              value={selected}
              onChange={(event) => setSelected(event.currentTarget.value)}
              disabled={disabled}
            >
              <option value="">{gt("Choose a template")}</option>
              {templates.map((entry) => (
                <option key={entry.key} value={entry.key}>
                  {entry.name}
                </option>
              ))}
            </select>
          </label>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={disabled || template === undefined}
            onClick={() => {
              if (template !== undefined) onSelect(template);
            }}
          >
            <T>Apply template</T>
          </Button>
        </div>
      )}
      {template?.about && <p>{template.about}</p>}
      {query.isSuccess &&
        query.data?.externalTemplates?.map((entry) => (
          <a
            key={entry.url}
            href={entry.url}
            target="_blank"
            rel="noopener noreferrer"
            className="underline"
          >
            {entry.name} <T>(tracker form)</T>
          </a>
        ))}
      {query.isSuccess && query.data?.blankIssuesEnabled === false && (
        <p>
          <T>This scope requires a template.</T>
        </p>
      )}
    </div>
  );
}

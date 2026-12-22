import { T, Var } from "gt-react";
import type { ReactNode } from "react";

import type { ViewProps } from "~/space/viewRegistry";
import { FileText } from "~/ui/icons";
import { Badge } from "~/ui/primitives/badge";

/** Identity card for a produced artifact. Connector panels stay with later observation work. */
export default function ArtifactResourceView({ resource, visible }: ViewProps<"artifact">) {
  const rows: ReadonlyArray<{
    readonly key: string;
    readonly label: ReactNode;
    readonly value: ReactNode;
    readonly numeric?: boolean;
  }> = [
    resource.revision
      ? {
          key: "revision",
          label: <T>Revision</T>,
          value: <Var>{resource.revision}</Var>,
          numeric: true,
        }
      : { key: "id", label: <T>Id</T>, value: <Var>{resource.artifactId}</Var> },
    ...(resource.sourceId
      ? [{ key: "source", label: <T>Source</T>, value: <Var>{resource.sourceId}</Var> }]
      : []),
    ...(resource.viewId
      ? [{ key: "view", label: <T>View</T>, value: <Var>{resource.viewId}</Var> }]
      : []),
    ...(resource.workItemId
      ? [{ key: "work", label: <T>Work</T>, value: <Var>{resource.workItemId}</Var> }]
      : []),
  ];

  return (
    <section
      data-slot="artifact-resource-view"
      data-visible={visible ? "true" : "false"}
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto bg-(--ex-canvas) p-4 text-(color:--ex-text)"
      aria-label={resource.artifactId}
    >
      <div className="flex flex-col gap-3 rounded-(--ex-radius-card) bg-(--ex-surface) p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              aria-hidden="true"
              className="grid size-8 shrink-0 place-items-center rounded-(--ex-radius-row) bg-(--ex-surface-subtle) text-(color:--ex-text-muted)"
            >
              <FileText size={16} />
            </span>
            <h2 className="truncate text-(length:--ex-text-title) font-semibold tracking-(--ex-tracking-title)">
              {resource.revision ? <T>Delivery record</T> : <T>Artifact</T>}
            </h2>
          </div>
          <Badge size="sm" variant={resource.revision ? "info" : "secondary"}>
            {resource.revision ? <T>Delivered</T> : <T>Recorded</T>}
          </Badge>
        </div>
        {resource.revision ? (
          <p className="text-(length:--ex-text-caption) text-(color:--ex-text-muted)">
            <T>
              The original file is not available for preview. This record identifies the delivered
              version.
            </T>
          </p>
        ) : null}
        <dl className="divide-y divide-(--ex-border) rounded-(--ex-radius-row) bg-(--ex-surface-subtle) px-3">
          {rows.map((row) => (
            <div
              key={row.key}
              className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-2 text-(length:--ex-text-caption)"
            >
              <dt className="shrink-0 text-(color:--ex-text-muted)">{row.label}</dt>
              <dd
                className={
                  row.numeric
                    ? "min-w-0 wrap-anywhere text-end tabular-nums text-(color:--ex-text)"
                    : "min-w-0 wrap-anywhere text-end font-mono text-(length:--ex-text-micro) text-(color:--ex-text)"
                }
              >
                {row.value}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

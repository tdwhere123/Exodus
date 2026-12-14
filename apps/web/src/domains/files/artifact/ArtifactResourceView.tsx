import { T, Var } from "gt-react";

import type { ViewProps } from "~/space/viewRegistry";

/** Identity card for a produced artifact. Connector panels stay with later observation work. */
export default function ArtifactResourceView({ resource, visible }: ViewProps<"artifact">) {
  return (
    <section
      data-slot="artifact-resource-view"
      data-visible={visible ? "true" : "false"}
      className="flex min-h-0 flex-1 flex-col gap-3 p-4"
      aria-label={resource.artifactId}
    >
      <h2 className="text-sm font-medium">
        {resource.revision ? <T>Delivery record</T> : <T>Artifact</T>}
      </h2>
      {resource.revision ? (
        <p className="text-sm text-(color:--ex-text-muted)">
          <T>
            The original file is not available for preview. This record identifies the delivered
            version.
          </T>
        </p>
      ) : null}
      <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 text-sm">
        {resource.revision ? (
          <>
            <dt className="text-(color:--ex-text-muted)">
              <T>Revision</T>
            </dt>
            <dd className="tabular-nums">
              <Var>{resource.revision}</Var>
            </dd>
          </>
        ) : (
          <>
            <dt className="text-(color:--ex-text-muted)">
              <T>Id</T>
            </dt>
            <dd className="wrap-anywhere">
              <Var>{resource.artifactId}</Var>
            </dd>
          </>
        )}
        {resource.sourceId ? (
          <>
            <dt className="text-(color:--ex-text-muted)">
              <T>Source</T>
            </dt>
            <dd className="wrap-anywhere">
              <Var>{resource.sourceId}</Var>
            </dd>
          </>
        ) : null}
        {resource.viewId ? (
          <>
            <dt className="text-(color:--ex-text-muted)">
              <T>View</T>
            </dt>
            <dd className="wrap-anywhere">
              <Var>{resource.viewId}</Var>
            </dd>
          </>
        ) : null}
        {resource.workItemId ? (
          <>
            <dt className="text-(color:--ex-text-muted)">
              <T>Work</T>
            </dt>
            <dd className="wrap-anywhere">
              <Var>{resource.workItemId}</Var>
            </dd>
          </>
        ) : null}
      </dl>
    </section>
  );
}

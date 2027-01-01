import { T, Var, useGT } from "gt-react";
import type { ReactNode } from "react";
import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import type { ArtifactResourceRef } from "@exodus/contracts/protocol/resource-ref";
import { useExactDelivery } from "~/domains/files/daily/MessageDocument";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { useEnvironmentScope } from "~/environments/access";
import { useFilesystemReadAccess } from "~/environments/workspace/filesystem";
import { projectEnvironment } from "~/environments/workspace/projects";
import { useAtomCommand } from "~/rpc/atomHooks";

import type { ViewProps } from "~/space/viewRegistry";
import { FileText } from "~/ui/icons";
import { Badge } from "~/ui/primitives/badge";

/** Read selected, retained text only from its explicit, currently authorized environment. */
function ArtifactDelivery({
  resource,
  visible,
}: {
  resource: ArtifactResourceRef;
  visible: boolean;
}) {
  const gt = useGT();
  const current = usePrimaryEnvironmentId();
  const environmentId = resource.environmentId ?? null;
  const fileAccess = useFilesystemReadAccess(environmentId);
  const canReadConversation = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const read = useAtomCommand(projectEnvironment.workbenchDocuments, { reportFailure: false });
  const allowed =
    visible &&
    environmentId !== null &&
    current === environmentId &&
    fileAccess.canReadFiles &&
    canReadConversation;
  const source =
    allowed &&
    resource.sourceId !== undefined &&
    resource.revision !== undefined &&
    resource.workItemId !== undefined &&
    resource.viewId === undefined
      ? { sourceId: resource.sourceId, revision: resource.revision }
      : null;
  const delivery = useExactDelivery(source, async (input) => {
    if (!allowed || environmentId === null || input.action !== "delivery") return null;
    const result = await read({ environmentId, input });
    return result._tag === "Success" ? result.value : null;
  });
  if (
    !source ||
    delivery === null ||
    (delivery !== undefined &&
      (delivery.locator.kind !== "work_artifact" ||
        delivery.locator.workItemId !== resource.workItemId))
  )
    return (
      <p className="text-(length:--ex-text-caption) text-(color:--ex-text-muted)">
        <T>
          The original file is not available for preview. This record identifies the delivered
          version.
        </T>
      </p>
    );
  if (delivery === undefined)
    return (
      <p role="status">
        <T>Loading…</T>
      </p>
    );
  return (
    <section className="grid gap-2">
      <p
        data-delivered-digest={delivery.digest}
        className="text-(length:--ex-text-caption) text-(color:--ex-text-muted)"
      >
        {gt("Delivered text · {digest}", { digest: delivery.digest.slice(0, 12) })}
      </p>
      <pre
        data-slot="delivered-text"
        className="max-h-[65vh] overflow-auto whitespace-pre-wrap break-words text-(length:--ex-text-body)"
      >
        {delivery.contents}
      </pre>
    </section>
  );
}

/** The record's source identity is retained even if its delivered text is unavailable. */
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
        {resource.revision !== undefined ? (
          <ArtifactDelivery
            key={JSON.stringify([
              resource.environmentId,
              resource.sourceId,
              resource.revision,
              resource.workItemId,
              resource.viewId,
            ])}
            resource={resource}
            visible={visible}
          />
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

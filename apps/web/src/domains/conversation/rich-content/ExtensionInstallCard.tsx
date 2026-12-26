import { useAtomValue } from "@effect/atom-react";
import { environmentSessionGenerationAtom } from "@exodus/client-runtime/transport/rpc";
import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@exodus/contracts/access";
import type { ExtensionInstallRequest } from "@exodus/contracts/observation";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { useRef, useState } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { useEnvironmentScope } from "~/environments/access";
import { useEnvironment } from "~/environments/environments";
import { useAtomCommand } from "~/rpc/atomHooks";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import { PuzzlePiece } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import {
  documentExtensionsCommand,
  ExtensionInstallImpact,
  extensionRequestQuery,
  useInvalidateDocumentCatalog,
} from "~/domains/environment/observation/observationQueries";

type Props = Pick<ExtensionInstallRequest, "conversationId" | "runId" | "requestId"> & {
  readonly environmentId: EnvironmentId;
};

export function ExtensionInstallCard(props: Props) {
  const { environmentId, conversationId, runId, requestId } = props;
  const host = useEnvironment(environmentId);
  const write = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const generation = useAtomValue(
    environmentSessionGenerationAtom(connectionAtomRuntime, environmentId),
  );
  if (!generation || !write || !operate || host?.connection.phase !== "connected") return null;
  return (
    <AuthorizedRequest
      key={JSON.stringify([environmentId, generation, conversationId, runId, requestId])}
      {...props}
      generation={generation}
    />
  );
}

function AuthorizedRequest({
  environmentId,
  conversationId,
  runId,
  requestId,
  generation,
}: Props & { readonly generation: number }) {
  const gt = useGT();
  const run = useAtomCommand(documentExtensionsCommand, { reportFailure: false });
  const invalidate = useInvalidateDocumentCatalog(environmentId);
  const query = useEnvironmentQuery(
    extensionRequestQuery({
      environmentId,
      input: { environmentId, generation, conversationId, runId, requestId },
    }),
  );
  const record =
    query.isSuccess && query.data?.kind === "requests"
      ? query.data.items.find(
          (item) =>
            item.conversationId === conversationId &&
            item.runId === runId &&
            item.requestId === requestId,
        )
      : undefined;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [accepted, setAccepted] = useState<string | null>(null);
  const lock = useRef(false);
  const current = query.data?.kind === "requests" ? query.data.current : undefined;
  const stale =
    record &&
    ((current?.revision ?? 0) !== record.expectedRevision || (current && current.id !== record.id));
  const preview = !!record?.permissions.includes("manualInput");
  const summary = !!record?.permissions.includes("observationSummary");

  async function decide(decision: "approve" | "reject") {
    if (lock.current || query.isPending || record?.status !== "pending" || error) return;
    if (decision === "approve" && (stale || (record.runtime && accepted !== record.digest))) return;
    lock.current = true;
    setBusy(true);
    try {
      const result = await run({
        environmentId,
        input: {
          action: "decide",
          requestId,
          digest: record.digest,
          decision,
          ...(decision === "approve" && preview ? { acceptPreview: true as const } : {}),
          ...(decision === "approve" && summary ? { acceptSummary: true as const } : {}),
          ...(decision === "approve" && record.runtime ? { acceptScript: true as const } : {}),
        },
      });
      if (result._tag === "Failure") {
        setError(gt("Decision unknown. Refresh before trying again."));
      } else if (
        result.value.kind !== "decision" ||
        result.value.requestId !== requestId ||
        result.value.status !== (decision === "approve" ? "approved" : "rejected")
      ) {
        setError(gt("The Host declined this decision. Refresh to check the request."));
      }
    } catch {
      setError(gt("Decision unknown. Refresh before trying again."));
    }
    invalidate();
    lock.current = false;
    setBusy(false);
  }
  if (!record && query.isPending) return null;
  if (!record || (error && record.status === "pending"))
    return (
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span role="alert">{error ?? gt("This installation request is unavailable.")}</span>
        <Button
          size="xs"
          variant="ghost"
          disabled={busy || query.isPending}
          onClick={() => {
            setError(null);
            query.refresh();
          }}
        >
          <T>Refresh</T>
        </Button>
      </div>
    );
  const source = {
    bundled: gt("Bundled with Exodus"),
    registry: record.origin ?? gt("Registry"),
    local: gt("Local catalog"),
    personal: gt("Private draft"),
  }[record.source];
  const access = {
    selection: gt("Selected text"),
    manualInput: gt("Manual input"),
    observationSummary: gt("Event titles"),
  };
  return (
    <section
      aria-label={gt("Installation request")}
      className="my-2 grid min-w-0 max-w-md gap-2 rounded-(--ex-radius-card) bg-(--ex-surface-subtle) p-3 text-xs leading-relaxed wrap-anywhere"
    >
      <div className="flex items-center gap-2">
        <PuzzlePiece size={18} aria-hidden="true" />
        <strong className="font-semibold">
          <bdi>{record.title}</bdi>
        </strong>
        <span className="text-(--ex-text-muted)">{record.version}</span>
      </div>
      {record.status === "pending" ? (
        <>
          <p className="text-(--ex-text-muted)">
            <bdi>{source}</bdi> · {gt("{count} tests passed in isolation", { count: record.tests })}
          </p>
          <p>
            {gt("Requested access: {scope}", {
              scope: record.permissions.map((permission) => access[permission]).join(" · "),
            })}
          </p>
          {stale ? (
            <p role="alert">
              <T>
                The installed version or its permissions changed. Decline this request and ask for a
                new one.
              </T>
            </p>
          ) : (
            <ExtensionInstallImpact
              environmentId={environmentId}
              entry={current}
              runtime={!!record.runtime}
              preview={preview}
              summary={summary}
            />
          )}
          <details>
            <summary className="cursor-pointer">
              <T>Review package</T>
            </summary>
            <div className="mt-1 grid min-w-0 gap-1">
              <bdi>{record.id}</bdi>
              {record.author && (
                <bdi>{gt("Listed author: {author}", { author: record.author })}</bdi>
              )}
              <code>{record.digest}</code>
              <pre dir="ltr" className="max-h-44 overflow-auto text-xs whitespace-pre-wrap">
                {record.json}
              </pre>
            </div>
          </details>
          <p className="text-(--ex-text-muted)">
            <T>Installation leaves this version disabled. Bot access is separate.</T>
          </p>
          {record.runtime && (
            <label>
              <input
                type="checkbox"
                disabled={busy}
                checked={accepted === record.digest}
                onChange={(e) => setAccepted(e.target.checked ? record.digest : null)}
              />
              <T>Allow this version to run isolated JavaScript on my input.</T>
            </label>
          )}
          <div className="flex flex-wrap gap-1">
            <Button
              size="xs"
              disabled={
                busy || query.isPending || stale || (!!record.runtime && accepted !== record.digest)
              }
              onClick={() => void decide("approve")}
            >
              <T>Approve installation</T>
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={busy || query.isPending}
              onClick={() => void decide("reject")}
            >
              <T>Decline</T>
            </Button>
          </div>
        </>
      ) : (
        <p role="status">
          {record.status === "approved" ? (
            <T>Installation approved</T>
          ) : (
            <T>Installation declined</T>
          )}
        </p>
      )}
    </section>
  );
}

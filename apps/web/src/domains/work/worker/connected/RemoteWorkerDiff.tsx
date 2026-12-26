import { createEnvironmentRpcCommand } from "@exodus/client-runtime/transport/rpc";
import type { EnvironmentId, WorkAttemptId } from "@exodus/contracts/protocol/identity";
import { EXODUS_WS_METHODS } from "@exodus/contracts/protocol/rpc";
import type { WorkAttemptProjection } from "@exodus/contracts/work";
import { T } from "gt-react";
import { useState } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { readPrimaryEnvironmentId } from "~/environments/environments";
import { useAtomCommand } from "~/rpc/atomHooks";
import { InlineButton } from "~/ui/primitives/button";

const readDiff = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:exodus:remote-worker-diff",
  tag: EXODUS_WS_METHODS.readRemoteWorkerDiff,
});

export function RemoteWorkerDiff({
  environmentId,
  attemptId,
  state,
}: {
  readonly environmentId: EnvironmentId;
  readonly attemptId: WorkAttemptId;
  readonly state: NonNullable<WorkAttemptProjection["remoteDiff"]>;
}) {
  const read = useAtomCommand(readDiff, { reportFailure: false });
  const [preview, setPreview] = useState<
    "closed" | "loading" | "denied" | "unavailable" | { readonly text: string }
  >("closed");

  if (state === "unchanged")
    return (
      <p>
        <T>No file changes in turn</T>
      </p>
    );
  if (state === "unavailable")
    return (
      <p>
        <T>File changes unavailable</T>
      </p>
    );

  const expanded = typeof preview === "object";
  const toggle = async () => {
    if (expanded) {
      setPreview("closed");
      return;
    }
    if (environmentId !== readPrimaryEnvironmentId()) return;
    setPreview("loading");
    const result = await read({ environmentId, input: { attemptId } });
    if (environmentId !== readPrimaryEnvironmentId() || result._tag !== "Success") {
      setPreview("unavailable");
      return;
    }
    setPreview(result.value.status === "ready" ? { text: result.value.text } : result.value.status);
  };

  return (
    <div data-slot="worker-remote-diff" className="grid min-w-0 justify-items-start gap-2">
      <InlineButton
        tone="default"
        touchTarget="padded"
        aria-expanded={expanded}
        disabled={preview === "loading"}
        onClick={toggle}
      >
        {expanded ? <T>Close</T> : preview === "loading" ? <T>Loading…</T> : <T>View diff</T>}
      </InlineButton>
      {preview === "denied" && (
        <p role="status">
          <T>Access denied</T>
        </p>
      )}
      {preview === "unavailable" && (
        <p role="status">
          <T>Unable to load diff preview.</T>
        </p>
      )}
      {expanded && (
        <pre className="m-0 max-h-96 w-full overflow-auto whitespace-pre text-xs">
          {preview.text}
        </pre>
      )}
    </div>
  );
}

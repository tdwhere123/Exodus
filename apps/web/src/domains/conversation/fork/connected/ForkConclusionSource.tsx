import type { ForkConclusionSourceReadRequest } from "@exodus/contracts/conversation";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { SourceReadResult } from "@exodus/contracts/source";
import { T, useGT } from "gt-react";
import { useRef, useState } from "react";

import { exodusStreams } from "~/environments/exodus";
import { useAtomCommand } from "~/rpc/atomHooks";
import { InlineButton } from "~/ui/primitives/button";

type ReadConclusion = (input: ForkConclusionSourceReadRequest) => Promise<SourceReadResult>;

export function ForkConclusionSource({
  bringBackId,
  read,
}: {
  readonly bringBackId: string;
  readonly read: ReadConclusion;
}) {
  const gt = useGT();
  const [result, setResult] = useState<SourceReadResult>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const inFlight = useRef(false);
  const inspect = async (cursor: ForkConclusionSourceReadRequest["cursor"]) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setFailed(false);
    // Drop the previous page before reauthorization; a denied next page cannot leave stale text.
    setResult(undefined);
    try {
      setResult(await read({ bringBackId, cursor, limit: 4096 }));
    } catch {
      setFailed(true);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  const unavailable =
    result && result.kind !== "page"
      ? {
          unauthorized: gt("You no longer have access to this original reply."),
          deleted: gt("The original reply was deleted."),
          not_found: gt("Original reply unavailable."),
          revision_mismatch: gt(
            "The original reply has changed. The cited version cannot be verified.",
          ),
        }[result.kind]
      : null;
  return (
    <div data-slot="fork-conclusion-source">
      <InlineButton tone="muted" disabled={busy} onClick={() => void inspect(null)}>
        <T>Check original reply</T>
      </InlineButton>
      {busy && (
        <p role="status">
          <T>Loading original reply…</T>
        </p>
      )}
      {failed && (
        <p role="alert">
          <T>Could not check the original reply. Try again.</T>
        </p>
      )}
      {unavailable && <p role="status">{unavailable}</p>}
      {result?.kind === "page" && (
        <>
          <p>
            {gt("Source {source} · revision {revision}", {
              source: result.source.sourceId,
              revision: result.source.revision,
            })}
          </p>
          <blockquote className="whitespace-pre-wrap wrap-anywhere">{result.text}</blockquote>
          {result.nextCursor && (
            <InlineButton
              tone="muted"
              disabled={busy}
              onClick={() => void inspect(result.nextCursor)}
            >
              <T>Next page of original reply</T>
            </InlineButton>
          )}
        </>
      )}
    </div>
  );
}

export function ConnectedForkConclusionSource({
  environmentId,
  bringBackId,
}: {
  readonly environmentId: EnvironmentId;
  readonly bringBackId: string;
}) {
  const run = useAtomCommand(exodusStreams.sourceRead, { reportFailure: false });
  return (
    <ForkConclusionSource
      bringBackId={bringBackId}
      read={async (input) => {
        const result = await run({ environmentId, input });
        if (result._tag !== "Success") throw new Error("Source read was not confirmed.");
        return result.value;
      }}
    />
  );
}

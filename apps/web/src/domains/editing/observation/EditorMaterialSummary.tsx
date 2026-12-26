import { useAtomValue } from "@effect/atom-react";
import { createTimelineCommands } from "@exodus/client-runtime/conversation/timeline";
import { environmentSessionGenerationAtom } from "@exodus/client-runtime/transport/rpc";
import type { EditorMaterialSummaryInput } from "@exodus/contracts/execution";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, Var } from "gt-react";
import { useId, useState } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import { Button } from "~/ui/primitives/button";

const { editorMaterialSummaryQuery } = createTimelineCommands(connectionAtomRuntime);

function MaterialDetails({
  environmentId,
  input,
}: {
  readonly environmentId: EnvironmentId;
  readonly input: EditorMaterialSummaryInput;
}) {
  const mountScope = useId();
  const generation = useAtomValue(
    environmentSessionGenerationAtom(connectionAtomRuntime, environmentId),
  );
  const query = useEnvironmentQuery(
    generation
      ? editorMaterialSummaryQuery(
          {
            environmentId,
            input: { ...input, environmentId, generation },
          },
          mountScope,
        )
      : null,
  );
  const data = query.data;
  return (
    <div className="grid gap-2" aria-live="polite">
      {query.isPending ? (
        <p>
          <T>Checking shared material…</T>
        </p>
      ) : query.error ? (
        <p>
          <T>Material check unavailable. Refresh to check current access.</T>
        </p>
      ) : data?.kind === "summary" ? (
        data.attempts.map((attempt) => (
          <div key={attempt.runId} className="grid gap-1">
            <p>
              <T>
                File version: <Var>{attempt.revision.digest.slice(0, 12)}</Var>
              </T>
            </p>
            <p>
              <T>Selected:</T>{" "}
              {attempt.selected.name && (
                <span>
                  <T>file name</T>{" "}
                </span>
              )}
              {attempt.selected.diagnostics && (
                <span>
                  <T>diagnostics</T>{" "}
                </span>
              )}
              {attempt.selection && (
                <span>
                  <T>
                    text offsets <Var>{attempt.selection.from}</Var>–
                    <Var>{attempt.selection.to}</Var>
                  </T>
                </span>
              )}
            </p>
            <p>
              {attempt.preparation === "prepared" ? (
                attempt.processed ? (
                  <T>Processed selection prepared.</T>
                ) : (
                  <T>Selected material prepared.</T>
                )
              ) : (
                <T>Material preparation is unconfirmed.</T>
              )}
            </p>
            <p>
              {attempt.provided === "request_attached" ? (
                <T>Material added to the request. Provider delivery is unconfirmed.</T>
              ) : (
                <T>Providing the material is unconfirmed.</T>
              )}
            </p>
            <p>
              <T>Model reading is unknown.</T>
            </p>
          </div>
        ))
      ) : data?.kind === "unavailable" ? (
        <p>
          <T>Material is no longer available with current access or file version.</T>
        </p>
      ) : (
        <p>
          <T>No prepared material is confirmed yet.</T>
        </p>
      )}
      <Button size="compact" onClick={query.refresh} disabled={query.isPending}>
        <T>Refresh material check</T>
      </Button>
    </div>
  );
}

export function EditorMaterialSummary({
  environmentId,
  input,
}: {
  readonly environmentId: EnvironmentId;
  readonly input: EditorMaterialSummaryInput;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-2 grid gap-2 text-xs">
      <Button size="compact" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <T>Hide material check</T> : <T>Check shared material</T>}
      </Button>
      {open && <MaterialDetails environmentId={environmentId} input={input} />}
    </div>
  );
}

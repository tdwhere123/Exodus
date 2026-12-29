import { makeCancelWorkEnvelope } from "@exodus/client-runtime/work";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { newExodusRequestId, useExodusDispatchCommand } from "~/environments/exodus";
import { Button } from "~/ui/primitives/button";
import type { OpenMatter } from "./matterQueries";

type Control = NonNullable<OpenMatter["workControl"]>;
type Stop = Control["items"][number]["stop"];

type Request = {
  envelope: ReturnType<typeof makeCancelWorkEnvelope>;
  status: "pending" | "unknown" | "rejected" | "accepted";
};

function stopKey({ payload }: Stop) {
  return JSON.stringify([payload.workItemId, payload.expectedVersion]);
}

export function useMatterStop(
  environmentId: EnvironmentId,
  refresh: () => void,
  control: Control | undefined,
) {
  const dispatch = useExodusDispatchCommand({ reportFailure: false });
  const [requests, setRequests] = useState(new Map<string, Request>());
  if (control && requests.size) {
    const current = new Set(control.items.map((item) => stopKey(item.stop)));
    const retained = new Map([...requests].filter(([key]) => current.has(key)));
    if (retained.size !== requests.size) setRequests(retained);
  }
  async function stop(command: Stop) {
    const key = stopKey(command);
    const request = requests.get(key);
    if (request?.status === "pending" || request?.status === "accepted") return;
    const { payload } = command;
    const envelope =
      request?.status === "unknown"
        ? request.envelope
        : makeCancelWorkEnvelope({ ...payload, requestId: newExodusRequestId() });
    setRequests((prev) => new Map(prev).set(key, { envelope, status: "pending" }));
    let status: "unknown" | "rejected" | "accepted" = "unknown";
    try {
      const result = await dispatch(environmentId, envelope);
      if (
        result._tag === "Success" &&
        result.value.command === "work.cancel" &&
        result.value.requestId === envelope.requestId
      ) {
        const { outcome } = result.value;
        if (outcome.kind === "success") {
          if (outcome.value.workItem.workItemId === payload.workItemId) status = "accepted";
        } else if (outcome.error._tag !== "internal_fault") status = "rejected";
      }
    } catch {
      // A lost reply leaves the same versioned request available for replay.
    }
    setRequests((prev) =>
      prev.get(key)?.envelope === envelope
        ? new Map(prev).set(key, { envelope, status })
        : prev,
    );
    refresh();
  }
  return { stop, requests };
}

export function MatterWorkControl({
  control,
  canEdit,
  stop,
  requests,
}: ReturnType<typeof useMatterStop> & { control: Control; canEdit: boolean }) {
  const gt = useGT();
  if (!control.items.length) return null;
  const statuses = {
    open: gt("Open"),
    running: gt("Running"),
    waiting: gt("Waiting"),
  };
  const reasons = {
    failed: gt("Failed"),
    user_decision: gt("Waiting for your decision"),
    unknown_outcome: gt("Outcome unknown"),
    project_grant_approval: gt("Waiting for project access"),
    host_grant_approval: gt("Waiting for host access"),
  };
  const phases = {
    accepted: gt("Accepted"),
    dispatch_unknown: gt("Dispatch unknown"),
    result_pending: gt("Result pending"),
    result_committed: gt("Result recorded"),
  };
  return (
    <section data-slot="matter-brief">
      <strong>{gt("Work in progress")}</strong>
      {control.items.map(
        ({ workItemId, status, phase, waitingReason, control, stop: command }) => {
          const request = requests.get(stopKey(command));
          return (
            <div key={workItemId} role="group" aria-label={workItemId}>
              <p>
                {[
                  workItemId,
                  waitingReason ? reasons[waitingReason] : statuses[status],
                  phase && phases[phase],
                  control === "blocked" && gt("New actions blocked"),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              {canEdit && (
                <Button
                  size="compact"
                  disabled={request?.status === "pending" || request?.status === "accepted"}
                  onClick={() => void stop(command)}
                >
                  <T>Stop work</T>
                </Button>
              )}
              {request && (
                <small role="status">
                  {request.envelope.payload.workItemId} ·{" "}
                  {request.status === "pending"
                    ? gt("Requesting stop…")
                    : request.status === "accepted"
                      ? gt("Stop request accepted. Dispatched actions may still finish.")
                      : request.status === "rejected"
                        ? gt("Stop request rejected. Check the latest status.")
                        : gt("Stop not confirmed. Check the latest status.")}
                </small>
              )}
            </div>
          );
        },
      )}
    </section>
  );
}

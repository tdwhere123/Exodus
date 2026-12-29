import { makeCancelWorkEnvelope } from "@exodus/client-runtime/work";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { useRef, useState } from "react";
import { newExodusRequestId, useExodusDispatchCommand } from "~/environments/exodus";
import { Button } from "~/ui/primitives/button";
import type { OpenMatter } from "./matterQueries";

type Control = NonNullable<OpenMatter["workControl"]>;
type Stop = NonNullable<Control["items"][number]["stop"]>;

export function useMatterStop(environmentId: EnvironmentId, refresh: () => void) {
  const dispatch = useExodusDispatchCommand({ reportFailure: false });
  const [request, setRequest] = useState<{
    envelope: ReturnType<typeof makeCancelWorkEnvelope>;
    status: "pending" | "unknown" | "rejected" | "accepted";
  } | null>(null);
  const sending = useRef(false);
  async function stop({ payload }: Stop) {
    if (sending.current) return;
    const envelope =
      request?.status === "unknown" &&
      request.envelope.payload.workItemId === payload.workItemId &&
      request.envelope.payload.expectedVersion === payload.expectedVersion
        ? request.envelope
        : makeCancelWorkEnvelope({ ...payload, requestId: newExodusRequestId() });
    sending.current = true;
    setRequest({ envelope, status: "pending" });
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
    sending.current = false;
    setRequest({ envelope, status });
    refresh();
  }
  return { stop, request };
}

export function MatterWorkControl({
  control,
  canEdit,
  stop,
  request,
}: ReturnType<typeof useMatterStop> & { control: Control; canEdit: boolean }) {
  const gt = useGT();
  if (!control.items.length && !request) return null;
  const statuses = {
    open: gt("Open"),
    running: gt("Running"),
    waiting: gt("Waiting"),
    completed: gt("Completed"),
    cancelled: gt("Cancelled"),
    rejected: gt("Rejected"),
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
      {control.items.length > 0 && <strong>{gt("Work in progress")}</strong>}
      {control.items.map(
        ({ workItemId, status, phase, waitingReason, control, stop: command }) => (
          <div key={workItemId}>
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
            {canEdit && command && (
              <Button
                size="compact"
                disabled={
                  request?.status === "pending" ||
                  (request?.status === "accepted" &&
                    request.envelope.payload.workItemId === workItemId &&
                    request.envelope.payload.expectedVersion ===
                      command.payload.expectedVersion)
                }
                onClick={() => void stop(command)}
              >
                <T>Stop work</T>
              </Button>
            )}
          </div>
        ),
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
    </section>
  );
}

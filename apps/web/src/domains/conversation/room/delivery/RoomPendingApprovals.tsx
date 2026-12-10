import { useAtomValue } from "@effect/atom-react";
import type { ThreadPendingApproval } from "@exodus/client-runtime/execution";
import { AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import type { ProviderApprovalDecision } from "@exodus/contracts/execution";
import {
  CommandId,
  type EnvironmentId,
  type RuntimeRequestId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import { T } from "gt-react";
import { useRef, useState } from "react";

import {
  ApprovalDescription,
  ApprovalChoices,
} from "~/domains/interaction/approval/ApprovalPrompt";
import { newExodusRequestId } from "~/environments/exodus";
import { useEnvironmentScope } from "~/environments/access";
import { environmentThreadDetails } from "~/environments/threads";
import { dispatchOrchestrationCommand, useOrchestrationCommand } from "~/environments/access";

type MemberApprovalProps = {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly requestIds: readonly RuntimeRequestId[];
  readonly name: string;
};

export function RoomPendingApprovals(props: MemberApprovalProps) {
  const canOperate = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  return canOperate ? <AuthorizedApprovals {...props} /> : null;
}

function AuthorizedApprovals({ environmentId, threadId, requestIds, name }: MemberApprovalProps) {
  const pending = useAtomValue(
    environmentThreadDetails.pendingRequestsAtom({ environmentId, threadId }),
  );
  const approvals = pending?.approvals.filter(
    (r) => r.responseCapability === "live" && requestIds.includes(r.requestId),
  );
  if (!approvals?.length) return null;
  return (
    <section data-slot="room-pending-approvals" aria-label={name}>
      <strong>{name}</strong>
      {approvals.map((request) => (
        <Approval key={request.requestId} {...{ environmentId, threadId, request }} />
      ))}
    </section>
  );
}

function Approval({
  environmentId,
  threadId,
  request,
}: Pick<MemberApprovalProps, "environmentId" | "threadId"> & {
  readonly request: ThreadPendingApproval;
}) {
  const send = useOrchestrationCommand(dispatchOrchestrationCommand, { reportFailure: false });
  const [feedback, setFeedback] = useState<"idle" | "submitting" | "committed" | "error">("idle");
  const locked = useRef(false);
  async function respond(decision: ProviderApprovalDecision) {
    if (locked.current) return;
    locked.current = true;
    setFeedback("submitting");
    try {
      const result = await send({
        environmentId,
        input: {
          type: "runtime-request.respond",
          commandId: CommandId.make(newExodusRequestId()),
          threadId,
          requestId: request.requestId,
          decision,
          answeredBy: { kind: "user" },
        },
      });
      if (result._tag === "Success") {
        setFeedback("committed");
        return;
      }
    } catch {
      /* Keep the same request available if the response was not confirmed. */
    }
    locked.current = false;
    setFeedback("error");
  }
  return (
    <div data-slot="room-approval">
      <ApprovalDescription request={request} />
      <div data-slot="room-approval-actions">
        <ApprovalChoices
          request={request}
          disabled={feedback === "submitting" || feedback === "committed"}
          onChoose={(d) => void respond(d)}
        />
      </div>
      {feedback === "error" && (
        <p role="alert">
          <T>The response could not be confirmed.</T>
        </p>
      )}
      {feedback === "committed" && (
        <p role="status">
          <T>Confirmed. Waiting for the update…</T>
        </p>
      )}
    </div>
  );
}

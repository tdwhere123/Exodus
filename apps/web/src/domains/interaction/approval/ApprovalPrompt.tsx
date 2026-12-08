import type { ThreadPendingApproval } from "@exodus/client-runtime/execution";
import type { ProviderApprovalDecision } from "@exodus/contracts/execution";
import { T } from "gt-react";
import { Button } from "~/ui/primitives/button";

/** The global inbox and the Room present the same provider-supplied prompt and choices. */
export function ApprovalDescription({ request }: { readonly request: ThreadPendingApproval }) {
  return (
    <>
      {request.title && request.title !== request.detail && request.title !== request.reason && (
        <p data-slot="attention-approval-title">
          <strong>{request.title}</strong>
        </p>
      )}
      {request.detail && <p>{request.detail}</p>}
      {request.reason && <p>{request.reason}</p>}
    </>
  );
}
export function ApprovalChoices({
  request,
  disabled,
  onChoose,
}: {
  readonly request: ThreadPendingApproval;
  readonly disabled: boolean;
  readonly onChoose: (decision: ProviderApprovalDecision) => void;
}) {
  return request.options?.length ? (
    request.options.map((option, index) => (
      <Button
        key={option.decision}
        disabled={disabled}
        size="compact"
        variant={index === 0 ? "default" : "secondary"}
        onClick={() => onChoose(option.decision)}
      >
        {option.label}
      </Button>
    ))
  ) : (
    <>
      <Button disabled={disabled} onClick={() => onChoose("accept")} size="compact">
        <T>Approve</T>
      </Button>
      <Button
        disabled={disabled}
        onClick={() => onChoose("decline")}
        size="compact"
        variant="secondary"
      >
        <T>Deny</T>
      </Button>
    </>
  );
}

import type { ThreadPendingApproval } from "@exodus/client-runtime/execution";
import type { ProviderApprovalDecision, ProviderApprovalOption } from "@exodus/contracts/execution";
import { T } from "gt-react";
import { useId } from "react";
import { Spinner } from "~/ui/layout/spinner";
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

/** Never promote a session-wide or permanent grant just because the provider listed it first. */
export function ApprovalChoices({
  request,
  disabled,
  onChoose,
  busyDecision,
}: {
  readonly request: { readonly options?: readonly ProviderApprovalOption[] | undefined };
  readonly disabled: boolean;
  readonly onChoose: (decision: ProviderApprovalDecision) => void;
  readonly busyDecision?: ProviderApprovalDecision | null;
}) {
  const warningId = useId();
  const options = request.options?.length
    ? request.options
    : ([
        { decision: "decline", label: <T>Deny</T>, warning: undefined },
        { decision: "accept", label: <T>Approve</T>, warning: undefined },
      ] as const);
  return (
    <>
      {options.map(({ decision, label, warning }) =>
        warning ? (
          <p
            key={decision}
            id={warningId + decision}
            className="basis-full wrap-anywhere text-(color:--ex-warning-text) text-(length:--ex-text-caption)"
          >
            {label}: {warning}
          </p>
        ) : null,
      )}
      {options.map(({ decision, label, warning }) => (
        <Button
          key={decision}
          disabled={disabled}
          size="sm-multiline"
          className="max-w-full"
          aria-busy={busyDecision === decision || undefined}
          aria-describedby={warning ? warningId + decision : undefined}
          variant={decision === "accept" && !warning ? "default" : "secondary"}
          onClick={() => onChoose(decision)}
        >
          {busyDecision === decision && <Spinner size="xs" aria-hidden />}
          <span className="min-w-0 wrap-anywhere">{label}</span>
        </Button>
      ))}
    </>
  );
}

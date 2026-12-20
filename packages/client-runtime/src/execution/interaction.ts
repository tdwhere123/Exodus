import {
  ProviderRequestKind,
  type OrchestrationV2RuntimeRequest,
} from "@exodus/contracts/execution";
import * as Schema from "effect/Schema";

export const isThreadApprovalKind = Schema.is(ProviderRequestKind);

/** Only questions can be answered by message after the live provider turn ends. */
export function threadRequestAction(
  request: Pick<OrchestrationV2RuntimeRequest, "kind" | "status" | "responseCapability">,
): "approval" | "question" | null {
  if (request.status !== "pending" || request.responseCapability.type === "not_resumable")
    return null;
  if (request.kind === "user_input") return "question";
  return request.responseCapability.type === "live" && isThreadApprovalKind(request.kind)
    ? "approval"
    : null;
}

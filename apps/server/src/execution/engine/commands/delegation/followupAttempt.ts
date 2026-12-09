import type { OrchestrationV2Command, OrchestrationV2DomainEvent } from "@exodus/contracts/execution";

export function pendingFollowupAttempt(
  pending: ReadonlyArray<OrchestrationV2DomainEvent>,
  messageId: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>["messageId"],
) {
  const message = pending
    .flatMap((event) =>
      event.type === "message.updated" && event.payload.id === messageId
        ? [event.payload]
        : [],
    )
    .at(-1);
  if (message?.runId == null) return undefined;
  // Only new attempts can own tasks; steers join an existing snapshot that cannot settle newly bound tasks.
  const startsAttempt = pending.some(
    (event) =>
      (event.type === "run.created" && event.payload.id === message.runId) ||
      (event.type === "run-attempt.created" && event.payload.runId === message.runId),
  );
  return startsAttempt ? { message, runId: message.runId } : undefined;
}

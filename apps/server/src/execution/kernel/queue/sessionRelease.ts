import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderSession,
} from "@exodus/contracts/execution";
import type { CommandId, ThreadId } from "@exodus/contracts/protocol/identity";
import type * as DateTime from "effect/DateTime";
import type { PendingExecutionEffect } from "../../outbox/EffectOutbox.ts";

type Release =
  | { readonly kind: "thread.archive" | "thread.delete" }
  | { readonly kind: "detach"; readonly reason: string | undefined }
  | {
      readonly kind: "run.start";
      readonly freshContext: boolean;
      readonly resumesAcrossInstances: boolean;
    };

function releaseReason(release: Release) {
  switch (release.kind) {
    case "thread.archive":
      return "Thread archived.";
    case "thread.delete":
      return "Thread deleted.";
    case "detach":
      return release.reason;
    case "run.start":
      if (release.freshContext) return "Started a fresh session.";
      return release.resumesAcrossInstances
        ? "Provider account changed; continuing the native thread."
        : "Provider or model selection changed.";
  }
}

export function planSessionRelease(input: {
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly sessions: ReadonlyArray<OrchestrationV2ProviderSession>;
  readonly now: DateTime.Utc;
  readonly release: Release;
}) {
  const { commandId, threadId, now, release } = input;
  const reason = releaseReason(release);
  const terminal = release.kind === "thread.archive" || release.kind === "thread.delete";
  const events: Array<
    Omit<Extract<OrchestrationV2DomainEvent, { type: "provider-session.detached" }>, "id">
  > = [];
  const effects: PendingExecutionEffect[] = [];
  for (const session of input.sessions) {
    // A failed turn can leave a reusable runtime attached. Both terminal commands
    // must release it, while a temporary detach must preserve the MCP credential.
    if (terminal && session.status === "stopped") continue;
    events.push({
      type: "provider-session.detached",
      threadId,
      driver: session.driver,
      providerInstanceId: session.providerInstanceId,
      occurredAt: now,
      payload: {
        providerSessionId: session.id,
        detachedAt: now,
        ...(reason === undefined ? {} : { reason }),
      },
    });
    effects.push({
      id: `effect:${commandId}:provider-session.detach:${session.id}`,
      commandId,
      threadId,
      request: {
        type: "provider-session.detach",
        providerSessionId: session.id,
        ...(reason === undefined ? {} : { detail: reason }),
        ...(terminal ? { revokeMcpCredential: true } : {}),
      },
    });
  }
  return { events, effects };
}

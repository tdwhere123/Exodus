import { RequestId } from "@exodus/contracts/protocol/identity";
import type { ExternalMcpChange, ExternalMcpServer } from "@exodus/contracts/protocol/mcp";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";

type Preview = NonNullable<ExternalMcpServer["pendingCalls"]>[number];
type Suspended = {
  readonly serverId: string;
  readonly version: number;
  readonly dispatchId: RequestId;
  readonly preview: Preview;
  readonly live: Effect.Effect<boolean>;
  readonly decision: Deferred.Deferred<boolean>;
};

// Only the suspended invocation holds its arguments. A restart drops it; replaying a settings
// receipt can acknowledge a human decision but cannot initiate a tool call.
export function makeCallApprovals() {
  const waiting = new Map<RequestId, Suspended>();
  const current = Effect.fn("ExternalMcp.currentCall")(function* (call: Suspended) {
    return (
      waiting.get(call.preview.requestId) === call &&
      call.preview.expiresAt > DateTime.formatIso(yield* DateTime.now) &&
      (yield* call.live)
    );
  });
  const ask = Effect.fn("ExternalMcp.ask")(function* (
    input: Pick<Suspended, "serverId" | "version" | "dispatchId" | "live">,
    details: Omit<Preview, "requestId" | "expiresAt">,
  ) {
    const requestId = RequestId.make("external-mcp:approval:" + uuidV4Unsafe());
    const decision = yield* Deferred.make<boolean>();
    const expiresAt = DateTime.formatIso(DateTime.add(yield* DateTime.now, { minutes: 2 }));
    const preview = { ...details, requestId, expiresAt };
    if (
      waiting.size >= 32 ||
      [...waiting.values()].some((item) => item.dispatchId === input.dispatchId)
    )
      return false;
    waiting.set(requestId, { ...input, preview, decision });
    return yield* Deferred.await(decision).pipe(
      Effect.timeoutOrElse({ duration: "2 minutes", orElse: () => Effect.succeed(false) }),
      Effect.ensuring(
        Effect.sync(() => {
          waiting.delete(requestId);
        }),
      ),
    );
  });
  const pending = Effect.fn("ExternalMcp.pendingCalls")(function* (
    serverId: string,
    version: number,
  ) {
    const previews: Preview[] = [];
    for (const call of waiting.values()) {
      if (call.serverId !== serverId) continue;
      if (!(yield* current(call))) yield* Deferred.succeed(call.decision, false);
      else if (call.version === version) previews.push(call.preview);
    }
    return previews;
  });
  const canDecide = Effect.fn("ExternalMcp.canDecide")(function* (request: ExternalMcpChange) {
    const call = waiting.get(request.requestId);
    return (
      call !== undefined &&
      call.serverId === request.serverId &&
      call.version === request.expectedVersion &&
      (yield* current(call))
    );
  });
  const complete = Effect.fn("ExternalMcp.finishDecision")(function* (request: ExternalMcpChange) {
    const call = waiting.get(request.requestId);
    if (call && request.change.kind === "decideCall")
      yield* Deferred.succeed(call.decision, request.change.approve);
  });
  return { ask, pending, canDecide, complete };
}

export type CallApprovals = ReturnType<typeof makeCallApprovals>;

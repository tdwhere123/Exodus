import type {
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
} from "@exodus/contracts/execution";
import type {
  ProviderSessionId,
  RuntimeRequestId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { AgentRuntimeEvent } from "@exodus/provider-core/server/AgentRuntimeProtocol";

type RequestEvent = Extract<AgentRuntimeEvent, { type: "interaction.requested" }>;
type Resolution = Extract<AgentRuntimeEvent, { type: "interaction.resolved" }>;

interface RuntimeTurn {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly providerTurn: OrchestrationV2ProviderTurn;
}

// One owner per physical runtime. Reopening a logical session must not carry its
// live turn or native request IDs into the replacement process.
export class RuntimeTurnOwner<
  Turn extends RuntimeTurn,
  Request extends { readonly runtimeRequestId: RuntimeRequestId },
> {
  readonly threadId: ThreadId;
  readonly sessionId: ProviderSessionId;
  #active: Turn | undefined;
  readonly #pending = new Map<
    string,
    { readonly turnId: string | undefined; readonly request: Request }
  >();

  constructor(sessionId: ProviderSessionId, threadId: ThreadId) {
    this.sessionId = sessionId;
    this.threadId = threadId;
  }

  get busy() {
    return this.#active !== undefined;
  }

  owns(thread: OrchestrationV2ProviderThread) {
    return thread.providerSessionId === this.sessionId && thread.appThreadId === this.threadId;
  }

  claim(turn: Turn) {
    if (
      this.#active ||
      !this.owns(turn.providerThread) ||
      turn.threadId !== this.threadId ||
      turn.providerTurn.providerThreadId !== turn.providerThread.id
    )
      return false;
    this.#active = turn;
    return true;
  }

  current(id: string | undefined) {
    return this.#active?.providerTurn.id === id ? this.#active : undefined;
  }

  // An interrupted startup or late terminal must never release the next turn.
  release(turn: Turn) {
    if (this.#active !== turn) return;
    const { id } = turn.providerTurn;
    this.#active = undefined;
    for (const [key, entry] of this.#pending) {
      if (entry.turnId === id) this.#pending.delete(key);
    }
  }

  reserve(event: RequestEvent, request: Request) {
    if (event.turnId !== undefined && !this.current(event.turnId)) return false;
    if (this.#pending.has(event.requestId)) return false;
    this.#pending.set(event.requestId, { turnId: event.turnId, request });
    return true;
  }

  resolve(event: Resolution) {
    const entry = this.#pending.get(event.requestId);
    // Pi may acknowledge a session-level request during the next active turn.
    // A turn-owned request, however, must always name its exact owner.
    if (!entry || (entry.turnId !== undefined && entry.turnId !== event.turnId)) return;
    this.#pending.delete(event.requestId);
    return entry.request;
  }

  responseTarget(requestId: RuntimeRequestId) {
    for (const [nativeId, { request }] of this.#pending) {
      if (request.runtimeRequestId === requestId) return { nativeId, request };
    }
    return undefined;
  }
}

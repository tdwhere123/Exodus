import { makeMainSendEnvelope } from "@exodus/client-runtime/conversation";
import type { AtomCommandResult } from "@exodus/client-runtime/transport/rpc";
import type { MainHeldQueueDisposition } from "@exodus/contracts/conversation";
import type { BotId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";

/**
 * The Main thread's user-stop pause as the client currently sees it.
 * - `unbound`: the Bot has no valid Main binding, or the Host has no projection for it, so
 *   there is no queue that could be held.
 * - `unknown`: the binding exists but its thread projection has not arrived; sending blind
 *   could hit a held queue, so the send waits.
 * - `loaded`: the thread projection is available.
 */
export type MainQueuePauseState =
  | { readonly status: "unbound" }
  | { readonly status: "unknown" }
  | {
      readonly status: "loaded";
      readonly paused: boolean;
      readonly pauseVersion: number;
      readonly heldCount: number;
    };

export interface MainQueueThreadProjection {
  readonly thread: {
    readonly queuePause?: { readonly version: number; readonly hold: unknown } | undefined;
    readonly pausedQueuedCount?: number | undefined;
  };
  readonly runs: ReadonlyArray<{ readonly status: string }>;
}

export function readMainQueuePauseState(
  binding: { readonly status: string; readonly threadId: ThreadId } | null,
  thread: MainQueueThreadProjection | null,
  threadStatus?: string,
): MainQueuePauseState {
  if (binding === null || binding.status !== "valid") return { status: "unbound" };
  if (thread === null)
    return threadStatus === "empty" ? { status: "unbound" } : { status: "unknown" };
  const pause = thread.thread.queuePause;
  return {
    status: "loaded",
    paused: pause?.hold != null,
    pauseVersion: pause?.version ?? 1,
    heldCount:
      thread.thread.pausedQueuedCount ??
      thread.runs.filter((run) => run.status === "queued").length,
  };
}

export type MainPausedSendChoice = MainHeldQueueDisposition;

type Gate =
  | { readonly kind: "ready"; readonly heldQueueDisposition: MainHeldQueueDisposition | undefined }
  | {
      readonly kind: "disposition_required";
      readonly pauseVersion: number;
      readonly heldCount: number;
    }
  | { readonly kind: "stale_pause_version" }
  | { readonly kind: "queue_unknown" };

/** Mirrors the Web send gate: a held queue needs an explicit choice for the current pause version. */
export function resolveMainPausedSendGate(
  queue: MainQueuePauseState,
  choice: MainPausedSendChoice | undefined,
): Gate {
  if (queue.status === "unknown") return { kind: "queue_unknown" };
  if (queue.status === "unbound" || !queue.paused)
    return { kind: "ready", heldQueueDisposition: undefined };
  if (choice === undefined)
    return {
      kind: "disposition_required",
      pauseVersion: queue.pauseVersion,
      heldCount: queue.heldCount,
    };
  if (choice.expectedPauseVersion !== queue.pauseVersion) return { kind: "stale_pause_version" };
  return {
    kind: "ready",
    heldQueueDisposition: {
      action: choice.action,
      expectedPauseVersion: choice.expectedPauseVersion,
    },
  };
}

export interface MainSendAttempt {
  readonly text: string;
  readonly requestId: string;
  readonly expectedVersion: number | null;
}

export interface MainPausedSendPrompt {
  readonly pauseVersion: number;
  readonly heldCount: number;
  /** True when the queue changed since the choice, or the Host refused this send. */
  readonly changed: boolean;
}

export type MainSendSubmissionResult =
  | { readonly kind: "accepted" }
  | { readonly kind: "rejected" }
  | { readonly kind: "unconfirmed" }
  | { readonly kind: "abandoned" }
  | { readonly kind: "queue_unknown" }
  | { readonly kind: "disposition_required"; readonly prompt: MainPausedSendPrompt };

export interface MainSendSubmissionDeps {
  readonly botId: BotId;
  /** Claims the persisted frozen request, or returns the one already frozen for this draft. */
  readonly claim: (next: { requestId: string; expectedVersion: number | null }) => MainSendAttempt;
  readonly flush: () => Promise<void>;
  /** Releases the frozen request; `accepted` also clears the sent text. */
  readonly settle: (requestId: string, accepted: boolean) => void;
  /** Re-reads the queue from the live projection; called again after every Host answer. */
  readonly readQueue: () => MainQueuePauseState;
  readonly maySend: () => boolean;
  readonly dispatch: (
    envelope: ReturnType<typeof makeMainSendEnvelope>,
  ) => Promise<
    AtomCommandResult<
      { readonly outcome: { readonly kind: string; readonly error?: unknown } },
      unknown
    >
  >;
}

// The Host maps held_queue_disposition_required to configuration_unavailable, a stale
// expectedPauseVersion to version_conflict, and held_queue_not_active to target_invalidated.
const PAUSE_REFUSAL_TAGS = new Set([
  "configuration_unavailable",
  "version_conflict",
  "target_invalidated",
]);

function tagOf(error: unknown): string | null {
  return typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    typeof error._tag === "string"
    ? error._tag
    : null;
}

function promptFrom(queue: MainQueuePauseState, changed: boolean): MainSendSubmissionResult | null {
  return queue.status === "loaded" && queue.paused
    ? {
        kind: "disposition_required",
        prompt: { pauseVersion: queue.pauseVersion, heldCount: queue.heldCount, changed },
      }
    : null;
}

/**
 * Sends the frozen Main request unless the queue is held and the person has not chosen, or
 * chose for a pause version that is no longer current. Nothing here clears a queue on its own:
 * `clear_and_send` only travels when the caller passes that explicit choice.
 *
 * While waiting for a choice, or while a dispatched request is unconfirmed, the frozen request
 * and its text stay exactly as they were. A definitive Host refusal is different: the Host has
 * recorded it for that requestId, and replaying the id with a disposition would change the
 * payload and become a request conflict. The draft text is kept and the refused identity is
 * released, so the next explicit choice freezes a fresh request for the same text.
 */
export async function submitMainSend(
  deps: MainSendSubmissionDeps,
  choice: MainPausedSendChoice | undefined,
  newAttempt: { requestId: string; expectedVersion: number | null },
): Promise<MainSendSubmissionResult> {
  const attempt = deps.claim(newAttempt);
  // Do not send until the same request can be reconstructed even if the app dies.
  await deps.flush();
  if (!deps.maySend()) return { kind: "abandoned" };

  const gate = resolveMainPausedSendGate(deps.readQueue(), choice);
  if (gate.kind === "queue_unknown") return { kind: "queue_unknown" };
  if (gate.kind === "disposition_required")
    return {
      kind: "disposition_required",
      prompt: { pauseVersion: gate.pauseVersion, heldCount: gate.heldCount, changed: false },
    };
  if (gate.kind === "stale_pause_version") {
    // The choice was made for an older pause. Ask again against the latest queue state.
    return promptFrom(deps.readQueue(), true) ?? { kind: "queue_unknown" };
  }

  const result = await deps.dispatch(
    makeMainSendEnvelope({
      requestId: attempt.requestId,
      expectedVersion: attempt.expectedVersion,
      botId: deps.botId,
      text: attempt.text,
      ...(gate.heldQueueDisposition === undefined
        ? {}
        : { heldQueueDisposition: gate.heldQueueDisposition }),
    }),
  );

  let refusal: string | null;
  if (result._tag === "Success") {
    if (result.value.outcome.kind !== "error") {
      deps.settle(attempt.requestId, true);
      return { kind: "accepted" };
    }
    refusal = tagOf(result.value.outcome.error);
  } else {
    refusal = tagOf(Cause.squash(result.cause));
    // Transport, permission and unknown failures stay conservative: keep the frozen request.
    if (refusal === null || !PAUSE_REFUSAL_TAGS.has(refusal)) return { kind: "unconfirmed" };
  }

  if (refusal !== null && PAUSE_REFUSAL_TAGS.has(refusal)) {
    const latest = deps.readQueue();
    const prompt = promptFrom(latest, true);
    if (prompt !== null) {
      deps.settle(attempt.requestId, false);
      return prompt;
    }
    if (latest.status === "unknown") {
      // The refused identity cannot be reused with a disposition, so release it and let the
      // next attempt gate on the queue once its projection has loaded.
      deps.settle(attempt.requestId, false);
      return { kind: "queue_unknown" };
    }
  }
  deps.settle(attempt.requestId, false);
  return { kind: "rejected" };
}

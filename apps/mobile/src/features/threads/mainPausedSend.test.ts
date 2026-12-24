import { AsyncResult } from "effect/reactivity";
import * as Cause from "effect/Cause";
import { describe, expect, it } from "vite-plus/test";
import { BotId } from "@exodus/contracts/protocol/identity";
import { ThreadId } from "@exodus/contracts/protocol/identity";

import {
  readMainQueuePauseState,
  resolveMainPausedSendGate,
  submitMainSend,
  type MainPausedSendChoice,
  type MainQueuePauseState,
  type MainSendSubmissionDeps,
} from "./mainPausedSend";

const botId = BotId.make("bot-main");
const paused = (pauseVersion: number, heldCount = 2): MainQueuePauseState => ({
  status: "loaded",
  paused: true,
  pauseVersion,
  heldCount,
});
const open: MainQueuePauseState = {
  status: "loaded",
  paused: false,
  pauseVersion: 3,
  heldCount: 0,
};

type Sent = { requestId: string; payload: Record<string, unknown> };

/**
 * In-memory stand-in for the persisted composer draft, with the same claim/settle rules as
 * use-composer-drafts: a claim keeps an existing frozen request, settling releases it and
 * clears the text only when accepted.
 */
function draftStore(text: string) {
  let draft: { text: string; mainSend?: { requestId: string; expectedVersion: number | null } } = {
    text,
  };
  return {
    snapshot: () => draft,
    claim(next: { requestId: string; expectedVersion: number | null }) {
      const attempt = draft.mainSend ?? next;
      if (draft.mainSend === undefined) draft = { ...draft, mainSend: attempt };
      return { text: draft.text, ...attempt };
    },
    settle(requestId: string, accepted: boolean) {
      if (draft.mainSend?.requestId !== requestId) return;
      draft = accepted ? { text: "" } : { text: draft.text };
    },
  };
}

function harness(text: string, queue: () => MainQueuePauseState) {
  const store = draftStore(text);
  const sent: Array<Sent> = [];
  let reply: (sent: Sent) => Awaited<ReturnType<MainSendSubmissionDeps["dispatch"]>> = () =>
    AsyncResult.success({ outcome: { kind: "success" } });
  let ids = 0;
  const deps: MainSendSubmissionDeps = {
    botId,
    claim: (next) => store.claim(next),
    flush: async () => {},
    settle: (requestId, accepted) => store.settle(requestId, accepted),
    readQueue: queue,
    maySend: () => true,
    dispatch: async (envelope) => {
      const record = {
        requestId: envelope.requestId,
        payload: envelope.payload as Record<string, unknown>,
      };
      sent.push(record);
      return reply(record);
    },
  };
  return {
    store,
    sent,
    deps,
    replyWith(next: typeof reply) {
      reply = next;
    },
    submit: (choice?: MainPausedSendChoice) =>
      submitMainSend(deps, choice, { requestId: `request-${++ids}`, expectedVersion: 7 }),
  };
}

const refused = (tag: string) =>
  AsyncResult.success({ outcome: { kind: "error", error: { _tag: tag } } });

describe("mobile Main paused queue send", () => {
  it("reads the pause from the bound Main thread projection", () => {
    const threadId = ThreadId.make("thread-main");
    expect(readMainQueuePauseState(null, null)).toEqual({ status: "unbound" });
    expect(readMainQueuePauseState({ status: "valid", threadId }, null, "synchronizing")).toEqual({
      status: "unknown",
    });
    expect(
      readMainQueuePauseState(
        { status: "valid", threadId },
        {
          thread: { queuePause: { version: 4, hold: { reason: "user_stop" } } },
          runs: [{ status: "queued" }, { status: "completed" }, { status: "queued" }],
        },
      ),
    ).toEqual(paused(4, 2));
    expect(
      readMainQueuePauseState(
        { status: "valid", threadId },
        { thread: { queuePause: { version: 5, hold: null } }, runs: [] },
      ),
    ).toEqual({ status: "loaded", paused: false, pauseVersion: 5, heldCount: 0 });
  });

  it("never picks a disposition on its own", () => {
    expect(resolveMainPausedSendGate(paused(2), undefined)).toEqual({
      kind: "disposition_required",
      pauseVersion: 2,
      heldCount: 2,
    });
    expect(
      resolveMainPausedSendGate(open, { action: "clear_and_send", expectedPauseVersion: 2 }),
    ).toEqual({ kind: "ready", heldQueueDisposition: undefined });
  });

  it("holds a send into a paused queue, keeping the draft and the frozen request", async () => {
    const h = harness("hello paused queue", () => paused(2));

    const first = await h.submit();
    expect(first).toEqual({
      kind: "disposition_required",
      prompt: { pauseVersion: 2, heldCount: 2, changed: false },
    });
    expect(h.sent).toEqual([]);
    const frozen = h.store.snapshot();
    expect(frozen.text).toBe("hello paused queue");
    expect(frozen.mainSend?.requestId).toBe("request-1");

    // Pressing send again is not a choice either.
    expect((await h.submit()).kind).toBe("disposition_required");
    expect(h.sent).toEqual([]);
    expect(h.store.snapshot()).toEqual(frozen);
  });

  it("sends resume_then_send with the chosen expectedPauseVersion on the frozen request", async () => {
    const h = harness("resume me", () => paused(2));
    await h.submit();

    const result = await h.submit({ action: "resume_then_send", expectedPauseVersion: 2 });
    expect(result).toEqual({ kind: "accepted" });
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]!.requestId).toBe("request-1");
    expect(h.sent[0]!.payload.heldQueueDisposition).toEqual({
      action: "resume_then_send",
      expectedPauseVersion: 2,
    });
    expect(h.store.snapshot().text).toBe("");
    expect(h.store.snapshot().mainSend).toBeUndefined();
  });

  it("sends clear_and_send only after the person explicitly chooses it", async () => {
    const h = harness("clear me", () => paused(5));
    await h.submit();
    await h.submit();
    expect(h.sent).toEqual([]);

    const result = await h.submit({ action: "clear_and_send", expectedPauseVersion: 5 });
    expect(result).toEqual({ kind: "accepted" });
    expect(h.sent.map((entry) => entry.payload.heldQueueDisposition)).toEqual([
      { action: "clear_and_send", expectedPauseVersion: 5 },
    ]);
  });

  it("does not send a choice made for an older pause and asks again with the latest state", async () => {
    let version = 2;
    const h = harness("stale choice", () => paused(version, 3));
    await h.submit();
    version = 4;

    const result = await h.submit({ action: "clear_and_send", expectedPauseVersion: 2 });
    expect(result).toEqual({
      kind: "disposition_required",
      prompt: { pauseVersion: 4, heldCount: 3, changed: true },
    });
    expect(h.sent).toEqual([]);
    expect(h.store.snapshot().text).toBe("stale choice");
    expect(h.store.snapshot().mainSend?.requestId).toBe("request-1");

    const retry = await h.submit({ action: "resume_then_send", expectedPauseVersion: 4 });
    expect(retry).toEqual({ kind: "accepted" });
    expect(h.sent[0]!.payload.heldQueueDisposition).toEqual({
      action: "resume_then_send",
      expectedPauseVersion: 4,
    });
  });

  it("re-reads the queue after the Host refuses a stale pause and keeps the draft", async () => {
    let queue: MainQueuePauseState = paused(2);
    const h = harness("host says stale", () => queue);
    await h.submit();
    h.replyWith(() => {
      // The pause moved on the Host between the local read and the dispatch.
      queue = paused(3, 1);
      return refused("version_conflict");
    });

    const result = await h.submit({ action: "resume_then_send", expectedPauseVersion: 2 });
    expect(result).toEqual({
      kind: "disposition_required",
      prompt: { pauseVersion: 3, heldCount: 1, changed: true },
    });
    expect(h.store.snapshot().text).toBe("host says stale");
    // The refused requestId is released: replaying it with another payload is a request conflict.
    expect(h.store.snapshot().mainSend).toBeUndefined();

    h.replyWith(() => AsyncResult.success({ outcome: { kind: "success" } }));
    expect(await h.submit({ action: "resume_then_send", expectedPauseVersion: 3 })).toEqual({
      kind: "accepted",
    });
    expect(h.sent[1]!.requestId).not.toBe("request-1");
    expect(h.sent[1]!.payload.heldQueueDisposition).toEqual({
      action: "resume_then_send",
      expectedPauseVersion: 3,
    });
  });

  it("offers the choice when the Host reports a held queue the client had not seen", async () => {
    let queue: MainQueuePauseState = open;
    const h = harness("unseen hold", () => queue);
    h.replyWith(() => {
      queue = paused(6);
      return refused("configuration_unavailable");
    });
    const result = await h.submit();
    expect(result).toEqual({
      kind: "disposition_required",
      prompt: { pauseVersion: 6, heldCount: 2, changed: true },
    });
    expect(h.sent[0]!.payload.heldQueueDisposition).toBeUndefined();
    expect(h.store.snapshot().text).toBe("unseen hold");
  });

  it("waits while the queue state is unknown and keeps an unconfirmed request frozen", async () => {
    let queue: MainQueuePauseState = { status: "unknown" };
    const h = harness("unknown queue", () => queue);
    expect(await h.submit()).toEqual({ kind: "queue_unknown" });
    expect(h.sent).toEqual([]);
    expect(h.store.snapshot().mainSend?.requestId).toBe("request-1");

    queue = open;
    h.replyWith(() => AsyncResult.failure(Cause.fail(new Error("socket closed"))));
    expect(await h.submit()).toEqual({ kind: "unconfirmed" });
    expect(h.store.snapshot().mainSend?.requestId).toBe("request-1");
    expect(h.store.snapshot().text).toBe("unknown queue");
  });

  it("keeps the existing behavior for an ordinary refusal", async () => {
    const h = harness("ordinary", () => open);
    h.replyWith(() => refused("permission_denied"));
    expect(await h.submit()).toEqual({ kind: "rejected" });
    expect(h.store.snapshot().text).toBe("ordinary");
    expect(h.store.snapshot().mainSend).toBeUndefined();
  });
});

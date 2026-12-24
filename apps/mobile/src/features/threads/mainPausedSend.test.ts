import { AsyncResult } from "effect/reactivity";
import * as Cause from "effect/Cause";
import { describe, expect, it } from "vite-plus/test";
import { BotId } from "@exodus/contracts/protocol/identity";
import { ThreadId } from "@exodus/contracts/protocol/identity";
import type { MainHeldQueueDisposition } from "@exodus/contracts/conversation";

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
  settled: true,
});
const open: MainQueuePauseState = {
  status: "loaded",
  paused: false,
  pauseVersion: 3,
  heldCount: 0,
  settled: false,
};
const settledOpen: MainQueuePauseState = { ...open, settled: true };

type Frozen = {
  requestId: string;
  expectedVersion: number | null;
  heldQueueDisposition?: MainHeldQueueDisposition;
};
type Sent = { requestId: string; payload: Record<string, unknown> };

/**
 * In-memory stand-in for the persisted composer draft, with the same claim/settle rules as
 * use-composer-drafts: a claim keeps an existing frozen request, settling releases it and
 * clears the text only when accepted.
 */
function draftStore(text: string, frozen?: Frozen) {
  let draft: { text: string; mainSend?: Frozen } =
    frozen === undefined ? { text } : { text, mainSend: frozen };
  const calls = { claim: 0, flush: 0 };
  return {
    calls,
    snapshot: () => draft,
    claim(next: Frozen) {
      calls.claim += 1;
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

function harness(text: string, queue: () => MainQueuePauseState, frozen?: Frozen) {
  const store = draftStore(text, frozen);
  const sent: Array<Sent> = [];
  let reply: (sent: Sent) => Awaited<ReturnType<MainSendSubmissionDeps["dispatch"]>> = () =>
    AsyncResult.success({ outcome: { kind: "success" } });
  let ids = 0;
  const deps: { -readonly [K in keyof MainSendSubmissionDeps]: MainSendSubmissionDeps[K] } = {
    botId,
    pending: () => store.snapshot().mainSend,
    draftText: () => store.snapshot().text,
    claim: (next) => store.claim(next),
    flush: async () => {
      store.calls.flush += 1;
    },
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
const transportFailure = (): Awaited<ReturnType<MainSendSubmissionDeps["dispatch"]>> =>
  AsyncResult.failure(Cause.fail(new Error("socket closed")));

describe("mobile Main paused queue send", () => {
  it("reads the pause from the bound Main thread projection", () => {
    const threadId = ThreadId.make("thread-main");
    expect(readMainQueuePauseState(null, null)).toEqual({ status: "unbound" });
    expect(
      readMainQueuePauseState(
        { status: "valid", threadId },
        {
          thread: { queuePause: { version: 4, hold: { reason: "user_stop" } } },
          runs: [{ status: "queued" }, { status: "completed" }, { status: "queued" }],
        },
      ),
    ).toEqual({ ...paused(4, 2), settled: false });
    expect(
      readMainQueuePauseState(
        { status: "valid", threadId },
        { thread: { queuePause: { version: 5, hold: null } }, runs: [] },
      ),
    ).toEqual({ status: "loaded", paused: false, pauseVersion: 5, heldCount: 0, settled: false });
    expect(
      readMainQueuePauseState(
        { status: "valid", threadId },
        { thread: { queuePause: { version: 5, hold: null } }, runs: [] },
        "live",
      ),
    ).toEqual({ status: "loaded", paused: false, pauseVersion: 5, heldCount: 0, settled: true });
  });

  it("treats a missing projection as unknown unless the Host says the thread is absent or deleted", () => {
    const binding = { status: "valid", threadId: ThreadId.make("thread-main") };
    for (const status of ["empty", "cached", "synchronizing", "live", undefined])
      expect(readMainQueuePauseState(binding, null, status)).toEqual({ status: "unknown" });
    expect(readMainQueuePauseState(binding, null, "absent")).toEqual({ status: "unbound" });
    expect(readMainQueuePauseState(binding, null, "deleted")).toEqual({ status: "unbound" });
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

  it("stops at the choice card without freezing the draft", async () => {
    const h = harness("hello paused queue", () => paused(2));

    const first = await h.submit();
    expect(first).toEqual({
      kind: "disposition_required",
      prompt: { pauseVersion: 2, heldCount: 2, changed: false },
    });
    expect(h.sent).toEqual([]);
    expect(h.store.calls).toEqual({ claim: 0, flush: 0 });
    expect(h.store.snapshot()).toEqual({ text: "hello paused queue" });

    // Pressing send again is not a choice either.
    expect((await h.submit()).kind).toBe("disposition_required");
    expect(h.store.calls).toEqual({ claim: 0, flush: 0 });
  });

  it("does not freeze the draft while the queue state is unknown or a choice is stale", async () => {
    let queue: MainQueuePauseState = { status: "unknown" };
    const h = harness("unknown queue", () => queue);
    expect(await h.submit()).toEqual({ kind: "queue_unknown" });
    queue = paused(4);
    expect(await h.submit({ action: "clear_and_send", expectedPauseVersion: 2 })).toEqual({
      kind: "disposition_required",
      prompt: { pauseVersion: 4, heldCount: 2, changed: true },
    });
    expect(h.sent).toEqual([]);
    expect(h.store.calls).toEqual({ claim: 0, flush: 0 });
    expect(h.store.snapshot()).toEqual({ text: "unknown queue" });
  });

  it("sends resume_then_send with the chosen expectedPauseVersion, freezing only before dispatch", async () => {
    const h = harness("resume me", () => paused(2));
    await h.submit();

    const result = await h.submit({ action: "resume_then_send", expectedPauseVersion: 2 });
    expect(result).toEqual({ kind: "accepted" });
    expect(h.store.calls).toEqual({ claim: 1, flush: 1 });
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]!.requestId).toBe("request-2");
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

  it("freezes the chosen disposition with the request and replays both while unconfirmed", async () => {
    let queue: MainQueuePauseState = paused(2);
    const h = harness("unconfirmed resume", () => queue);
    h.replyWith(transportFailure);
    expect(await h.submit({ action: "resume_then_send", expectedPauseVersion: 2 })).toEqual({
      kind: "unconfirmed",
    });
    expect(h.store.snapshot().mainSend).toEqual({
      requestId: "request-1",
      expectedVersion: 7,
      heldQueueDisposition: { action: "resume_then_send", expectedPauseVersion: 2 },
    });

    // The queue moved on and the person taps the other choice: the frozen request is replayed
    // unchanged, so the Host never sees the same requestId with a different payload.
    queue = paused(3);
    h.replyWith(() => AsyncResult.success({ outcome: { kind: "success" } }));
    expect(await h.submit({ action: "clear_and_send", expectedPauseVersion: 3 })).toEqual({
      kind: "accepted",
    });
    expect(h.sent).toHaveLength(2);
    expect(h.sent[1]).toEqual(h.sent[0]);
    expect(h.sent[1]!.requestId).toBe("request-1");
    expect(h.sent[1]!.payload.heldQueueDisposition).toEqual({
      action: "resume_then_send",
      expectedPauseVersion: 2,
    });
  });

  it("replays an unconfirmed request that was sent without a disposition without adding one", async () => {
    let queue: MainQueuePauseState = open;
    const h = harness("unconfirmed plain", () => queue);
    h.replyWith(transportFailure);
    expect(await h.submit()).toEqual({ kind: "unconfirmed" });
    expect(h.store.snapshot().mainSend).toEqual({ requestId: "request-1", expectedVersion: 7 });

    queue = paused(9);
    await h.submit({ action: "clear_and_send", expectedPauseVersion: 9 });
    expect(h.sent[1]!.requestId).toBe("request-1");
    expect(h.sent[1]!.payload.heldQueueDisposition).toBeUndefined();
  });

  it("re-reads the queue after the Host refuses a stale pause and keeps the draft", async () => {
    let queue: MainQueuePauseState = paused(2);
    const h = harness("host says stale", () => queue);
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
    expect(h.sent[1]!.requestId).not.toBe(h.sent[0]!.requestId);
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

  it("waits for the latest queue when the Host refuses for a pause the projection has not shown", async () => {
    const h = harness("lagging projection", () => open);
    h.replyWith(() => refused("configuration_unavailable"));
    expect(await h.submit()).toEqual({ kind: "queue_refresh" });
    expect(h.store.snapshot()).toEqual({ text: "lagging projection" });

    const stale = harness("lagging stale", () => open);
    stale.replyWith(() => refused("version_conflict"));
    expect(await stale.submit()).toEqual({ kind: "queue_refresh" });
  });

  it("keeps an unconfirmed request frozen across a transport failure", async () => {
    const h = harness("plain", () => open);
    h.replyWith(transportFailure);
    expect(await h.submit()).toEqual({ kind: "unconfirmed" });
    expect(h.store.snapshot().mainSend?.requestId).toBe("request-1");
    expect(h.store.snapshot().text).toBe("plain");
  });

  it("keeps the existing behavior for an ordinary refusal", async () => {
    const h = harness("ordinary", () => open);
    h.replyWith(() => refused("permission_denied"));
    expect(await h.submit()).toEqual({ kind: "rejected" });
    expect(h.store.snapshot().text).toBe("ordinary");
    expect(h.store.snapshot().mainSend).toBeUndefined();
  });

  it("treats a non-pause refusal as ordinary once the live projection shows no pause", async () => {
    for (const tag of ["version_conflict", "configuration_unavailable"]) {
      const h = harness("live open " + tag, () => settledOpen);
      h.replyWith(() => refused(tag));
      expect(await h.submit()).toEqual({ kind: "rejected" });
      expect(h.store.snapshot()).toEqual({ text: "live open " + tag });
    }
    // A cached projection may still lag behind the Host, so it keeps waiting.
    const lagging = harness("cached open", () => open);
    lagging.replyWith(() => refused("version_conflict"));
    expect(await lagging.submit()).toEqual({ kind: "queue_refresh" });
  });

  it("releases a legacy frozen request that conflicts and asks for the choice again", async () => {
    let queue: MainQueuePauseState = paused(4);
    const h = harness("legacy paused", () => queue, { requestId: "legacy-1", expectedVersion: 7 });
    h.replyWith(() => refused("request_conflict"));
    expect(await h.submit()).toEqual({
      kind: "disposition_required",
      prompt: { pauseVersion: 4, heldCount: 2, changed: true },
    });
    expect(h.sent[0]!.requestId).toBe("legacy-1");
    expect(h.store.snapshot()).toEqual({ text: "legacy paused" });

    h.replyWith(() => AsyncResult.success({ outcome: { kind: "success" } }));
    expect(await h.submit({ action: "resume_then_send", expectedPauseVersion: 4 })).toEqual({
      kind: "accepted",
    });
    expect(h.sent[1]!.requestId).not.toBe("legacy-1");
    expect(h.sent[1]!.payload.heldQueueDisposition).toEqual({
      action: "resume_then_send",
      expectedPauseVersion: 4,
    });

    queue = settledOpen;
    const plain = harness("legacy open", () => queue, {
      requestId: "legacy-2",
      expectedVersion: 7,
    });
    // The Host reports a request conflict as a failed command, not an error receipt.
    plain.replyWith(
      () =>
        AsyncResult.failure(
          Cause.fail({ _tag: "request_conflict", requestId: "legacy-2" }),
        ) as Awaited<ReturnType<MainSendSubmissionDeps["dispatch"]>>,
    );
    expect(await plain.submit()).toEqual({ kind: "legacy_conflict" });
    expect(plain.store.snapshot()).toEqual({ text: "legacy open" });
  });

  it("keeps a conflicting request that recorded its disposition unconfirmed", async () => {
    const h = harness("recorded", () => paused(4), {
      requestId: "frozen-1",
      expectedVersion: 7,
      heldQueueDisposition: { action: "resume_then_send", expectedPauseVersion: 4 },
    });
    h.replyWith(() => refused("request_conflict"));
    expect(await h.submit()).toEqual({ kind: "rejected" });
  });

  it("releases a request frozen by this call when the session ends before dispatch", async () => {
    const h = harness("abandoned", () => open);
    let checks = 0;
    h.deps.maySend = () => ++checks > 1;
    // Gate passes, claim + flush happen, then the session is gone before dispatch.
    h.deps.flush = async () => {
      h.store.calls.flush += 1;
      h.deps.maySend = () => false;
    };
    expect(await h.submit()).toEqual({ kind: "abandoned" });
    expect(h.store.calls).toEqual({ claim: 1, flush: 1 });
    expect(h.sent).toEqual([]);
    expect(h.store.snapshot()).toEqual({ text: "abandoned" });
  });

  it("keeps an existing unconfirmed request when the session ends before its replay", async () => {
    const h = harness("retry later", () => open, { requestId: "frozen-2", expectedVersion: 7 });
    h.deps.maySend = () => false;
    expect(await h.submit()).toEqual({ kind: "unconfirmed" });
    expect(h.store.snapshot()).toEqual({
      text: "retry later",
      mainSend: { requestId: "frozen-2", expectedVersion: 7 },
    });
  });
});

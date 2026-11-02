import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openBizStore } from "./open.js";
import { deliverOne, reconcilePendingOutbox } from "./outbox.js";
import { MapConflictError } from "./types.js";
import type { DeliveryDeps } from "./types.js";

async function prep() {
  const dir = await mkdtemp(join(tmpdir(), "biz-out-"));
  const opened = openBizStore(join(dir, "biz.sqlite"));
  assert.equal(opened.ok, true);
  if (!opened.ok) throw new Error("open failed");
  const store = opened.store;
  store.createRoom({ roomId: "r1", kind: "dm" });
  store.upsertSessionMap({ logicalSessionId: "s1", piConversationId: "7", roomId: "r1" });
  store.commitBusinessIntent({
    dedupeKey: "k",
    roomId: "r1",
    messageId: "m1",
    authorKind: "user",
    authorId: "u",
    payload: { text: "ping" },
    deliveries: [{ logicalSessionId: "s1", deliveryId: "d1" }],
  });
  return { dir, store };
}

test("pending reconcile delivers via injected Pi surface", async () => {
  const { dir, store } = await prep();
  try {
    const submits: string[] = [];
    const deps: DeliveryDeps = {
      context: {},
      async getConversation() {
        return {
          id: "7",
          async submit(input: { requestId: string }) {
            submits.push(input.requestId);
            return { id: "sub-1" };
          },
        };
      },
    };
    const report = await reconcilePendingOutbox(store, deps);
    assert.equal(report.scanned, 1);
    assert.equal(report.byOutcome.delivered, 1);
    assert.equal(store.getOutbox("d1")!.status, "delivered");
    assert.deepEqual(submits, ["d1"]);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("reconcile marks delivered when prior submission observable (crash window)", async () => {
  const { dir, store } = await prep();
  try {
    let submitCalls = 0;
    const deps: DeliveryDeps = {
      context: {},
      async getConversation() {
        return {
          id: "7",
          async submit() {
            submitCalls += 1;
            return { id: "should-not" };
          },
        };
      },
      async findSubmissionByRequest(_c, requestId) {
        if (requestId === "d1") return { id: "prior-sub" };
        return undefined;
      },
    };
    const r = await deliverOne(store, "d1", deps);
    assert.equal(r.outcome, "reconciled-delivered");
    assert.equal(submitCalls, 0);
    assert.equal(store.getOutbox("d1")!.pi_submission_id, "prior-sub");
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("MAP_CONFLICT stays explicit; inactive map blocks outbox", async () => {
  const { dir, store } = await prep();
  try {
    assert.throws(
      () => store.upsertSessionMap({ logicalSessionId: "s1", piConversationId: "other" }),
      (e: unknown) => e instanceof MapConflictError,
    );
    store.upsertSessionMap({
      logicalSessionId: "s1",
      piConversationId: "7",
      status: "blocked",
    });
    const r = await deliverOne(store, "d1", {
      context: {},
      async getConversation() {
        throw new Error("should not call");
      },
    });
    assert.equal(r.outcome, "blocked");
    assert.equal(store.getOutbox("d1")!.status, "blocked");
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("submit error pauses as blocked — never invents success", async () => {
  const { dir, store } = await prep();
  try {
    const r = await deliverOne(store, "d1", {
      context: {},
      async getConversation() {
        return {
          id: "7",
          async submit() {
            throw new Error("boom");
          },
        };
      },
    });
    assert.equal(r.outcome, "blocked");
    assert.equal(store.getOutbox("d1")!.status, "blocked");
    assert.match(store.getOutbox("d1")!.last_error ?? "", /external-side-effect-pause/);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openBizStore } from "../open.js";
import { deliverOne } from "../outbox.js";
import { ViewHub } from "./hub.js";
import type { DeliveryDeps } from "../types.js";

async function openPair() {
  const dir = await mkdtemp(join(tmpdir(), "biz-view-"));
  const opened = openBizStore(join(dir, "biz.sqlite"));
  assert.equal(opened.ok, true);
  if (!opened.ok) throw new Error("open");
  return { dir, store: opened.store };
}

test("SSE disconnect does not stop outbox advancement", async () => {
  const { dir, store } = await openPair();
  try {
    store.createRoom({ roomId: "r1", kind: "dm" });
    store.upsertSessionMap({ logicalSessionId: "s1", piConversationId: "1", roomId: "r1" });
    store.commitBusinessIntent({
      dedupeKey: "k",
      roomId: "r1",
      messageId: "m1",
      authorKind: "user",
      authorId: "u",
      payload: { text: "x" },
      deliveries: [{ logicalSessionId: "s1", deliveryId: "d1" }],
    });
    store.updateWorkItemStatus(
      store.createWorkItem({ workItemId: "wi1", title: "bg", goal: {}, status: "running" })
        .work_item_id,
      "running",
    );

    const hub = new ViewHub(store, { runtimeInstanceId: "rt-test" });
    assert.equal(hub.historyAccumulatorKind, "none-global");

    const chunks: string[] = [];
    let resolveConnected: () => void;
    const connected = new Promise<void>((r) => {
      resolveConnected = r;
    });

    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      if (req.url?.startsWith("/v1/stream")) {
        const url = new URL(req.url, "http://127.0.0.1");
        const cursor = url.searchParams.get("cursor");
        hub.subscribe(res, cursor ? Number(cursor) : null);
        resolveConnected!();
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const port = addr.port;

    const ac = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}/v1/stream`, { signal: ac.signal });
    assert.equal(res.status, 200);
    await connected;
    // Read a bit then abort (= view disconnect)
    const reader = res.body!.getReader();
    const first = await reader.read();
    assert.equal(first.done, false);
    chunks.push(new TextDecoder().decode(first.value));
    ac.abort();
    try {
      await reader.cancel();
    } catch {
      /* ignore */
    }

    // Wait briefly for close handler
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(hub.subscriberCount, 0);

    // Background outbox still advances without any subscriber
    const deps: DeliveryDeps = {
      context: {},
      async getConversation() {
        return {
          id: "1",
          async submit() {
            return { id: "sub-bg" };
          },
        };
      },
    };
    const delivered = await deliverOne(store, "d1", deps);
    assert.equal(delivered.outcome, "delivered");
    assert.equal(store.getOutbox("d1")!.status, "delivered");
    assert.equal(store.getWorkItem("wi1")!.status, "running");

    server.close();
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("reconnect from cursor; gap hints snapshot; history page bounded", async () => {
  const { dir, store } = await openPair();
  try {
    store.createRoom({ roomId: "r1", kind: "dm" });
    store.upsertSessionMap({ logicalSessionId: "s1", piConversationId: "1", roomId: "r1" });
    for (let i = 0; i < 5; i++) {
      store.commitBusinessIntent({
        dedupeKey: `k${i}`,
        roomId: "r1",
        messageId: `m${i}`,
        authorKind: "user",
        authorId: "u",
        payload: { text: `t${i}` },
        deliveries: [{ logicalSessionId: "s1", deliveryId: `d${i}` }],
      });
    }
    const hub = new ViewHub(store, { ringCapacity: 32, runtimeInstanceId: "rt-2" });
    const e1 = hub.publish({
      kind: "message",
      entityId: "m0",
      revision: 1,
      type: "message.appended",
      payload: { messageId: "m0" },
    });
    hub.publish({
      kind: "outbox",
      entityId: "d0",
      revision: 1,
      type: "outbox.updated",
      payload: { status: "pending" },
    });
    assert.ok(e1.seq >= 1);

    const page = hub.historyPage("r1", { limit: 2 });
    assert.equal(page.items.length, 2);
    assert.ok(page.nextBefore);
    assert.equal(page.windowLimit, 2);

    // Negative probe: must not use a growing global array for history
    const g = globalThis as Record<string, unknown>;
    assert.equal(Array.isArray(g["__exodusAllMessages"]), false);
    assert.equal(hub.historyAccumulatorKind, "none-global");

    const frames: string[] = [];
    const server = createServer((_req, res) => {
      hub.subscribe(res, 0);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const ac = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}/`, { signal: ac.signal });
    const reader = res.body!.getReader();
    const { value } = await reader.read();
    frames.push(new TextDecoder().decode(value));
    assert.match(frames.join(""), /event: snapshot/);
    ac.abort();
    try {
      await reader.cancel();
    } catch {
      /* ignore */
    }
    server.close();
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("optimistic success forbidden: publish must not claim approved/succeeded without store", async () => {
  const { dir, store } = await openPair();
  try {
    const hub = new ViewHub(store);
    store.createRoom({ roomId: "r1", kind: "dm" });
    const wi = store.createWorkItem({
      workItemId: "wi1",
      title: "t",
      goal: {},
      status: "running",
    });
    const ap = store.createApproval({
      approvalId: "ap1",
      actionKind: "tool",
      targetSummary: "x",
      workItemId: wi.work_item_id,
    });
    // UI may show pending-send; must not flip approval/workitem via view alone.
    hub.publish({
      kind: "approval",
      entityId: ap.approval_id,
      revision: 1,
      type: "approval.updated",
      payload: { status: store.getApproval("ap1")!.status },
    });
    assert.equal(store.getApproval("ap1")!.status, "pending");
    assert.equal(store.getWorkItem("wi1")!.status, "running");
    assert.notEqual(store.getWorkItem("wi1")!.status, "succeeded");
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

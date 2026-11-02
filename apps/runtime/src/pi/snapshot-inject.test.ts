import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import type { Message } from "@earendil-works/pi-ai";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { FakeMemory, newSourceRef, snapshotFingerprint } from "./memory/fake-memory.js";
import {
  createSnapshotInjectExtension,
  MEMORY_SECTION_MARKER,
} from "./memory/snapshot-inject.js";
import { basePromptExtension } from "./extensions.js";
import { BACKGROUND_CONTEXT, openTestStack } from "./test-stack.js";

function extractMemorySegment(messages: readonly Message[]): string | undefined {
  for (const m of messages) {
    if (m.role !== "user") continue;
    const text =
      typeof m.content === "string"
        ? m.content
        : m.content.map((c) => (c.type === "text" ? c.text : "")).join("");
    const idx = text.indexOf(`[${MEMORY_SECTION_MARKER}]`);
    if (idx >= 0) return text.slice(idx);
  }
  return undefined;
}

function hash(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}

const itemA = {
  itemId: "m1",
  text: "alpha-fact-original",
  order: 1,
  authVersion: "auth-v1",
  sourceRefs: [newSourceRef({ sourceId: "src-a", digest: "da" })],
};

const itemB = {
  itemId: "m2",
  text: "beta-fact-original",
  order: 2,
  authVersion: "auth-v1",
  sourceRefs: [newSourceRef({ sourceId: "src-b", digest: "db" })],
};

test("NEG: re-resolve on every beforeRequest picks up mutated memory (detectability)", async () => {
  const memory = new FakeMemory({ items: [itemA, itemB] });
  const hooks: { reused: boolean; fp: string }[] = [];
  const captured: string[] = [];

  const inject = createSnapshotInjectExtension({
    memory,
    principal: {
      profileId: "p1",
      agentId: "a1",
      conversationId: "c1",
      grantRevision: "g1",
    },
    reResolveOnEveryRequest: true,
    onBeforeRequest: ({ reused, snapshot }) => {
      hooks.push({ reused, fp: snapshotFingerprint(snapshot) });
    },
  });

  const stack = await openTestStack({
    extensions: [basePromptExtension(), inject],
    settings: { retry: { enabled: true, maxRetries: 2, baseDelayMs: 5, maxAgentDelayMs: 20 } },
    responses: [
      (context) => {
        const seg = extractMemorySegment(context.messages);
        assert.ok(seg, "first request must carry memory segment");
        captured.push(seg!);
        memory.setItems([
          {
            ...itemA,
            text: "alpha-fact-MUTATED",
            authVersion: "auth-v2",
            order: 9,
          },
          {
            ...itemB,
            text: "beta-reordered",
            order: 0,
            sourceRefs: [newSourceRef({ sourceId: "src-b-new", digest: "db2" })],
          },
        ]);
        return fauxAssistantMessage("transient", {
          stopReason: "error",
          errorMessage: "rate limit 429 overloaded",
        });
      },
      (context) => {
        const seg = extractMemorySegment(context.messages);
        assert.ok(seg, "retry request must carry memory segment");
        captured.push(seg!);
        return fauxAssistantMessage("ok-after-retry");
      },
    ],
  });

  try {
    const root = await stack.host.root();
    const sub = await root.submit(
      { type: "input", content: "neg detect", requestId: "neg-1" },
      BACKGROUND_CONTEXT,
    );
    await sub.wait(BACKGROUND_CONTEXT);
    await root.waitForIdle(BACKGROUND_CONTEXT);

    assert.equal(captured.length, 2);
    assert.notEqual(
      hash(captured[0]!),
      hash(captured[1]!),
      "neg: mutated memory must change injected text",
    );
    assert.ok(captured[0]!.includes("alpha-fact-original"));
    assert.ok(captured[1]!.includes("alpha-fact-MUTATED"));
    assert.ok(captured[1]!.includes("auth-v2"));
    assert.ok(hooks.every((h) => h.reused === false), "neg path never reuses memo");
    assert.notEqual(hooks[0]?.fp, hooks[1]?.fp);
  } finally {
    await stack.host.close();
  }
});

test("POS: snapshot-then-inject reuses persisted texts/order/auth/sourceRefs across retry", async () => {
  const memory = new FakeMemory({ items: [itemA, itemB] });
  const hooks: { reused: boolean; fp: string; snapshotId: string }[] = [];
  const captured: string[] = [];
  const fingerprints: string[] = [];

  const inject = createSnapshotInjectExtension({
    memory,
    principal: {
      profileId: "p1",
      agentId: "a1",
      conversationId: "c1",
      grantRevision: "g1",
    },
    reResolveOnEveryRequest: false,
    onBeforeRequest: ({ reused, snapshot }) => {
      hooks.push({
        reused,
        fp: snapshotFingerprint(snapshot),
        snapshotId: snapshot.contextSnapshotId,
      });
      fingerprints.push(snapshotFingerprint(snapshot));
    },
  });

  const stack = await openTestStack({
    extensions: [basePromptExtension(), inject],
    settings: { retry: { enabled: true, maxRetries: 2, baseDelayMs: 5, maxAgentDelayMs: 20 } },
    responses: [
      (context) => {
        const seg = extractMemorySegment(context.messages);
        assert.ok(seg);
        captured.push(seg!);
        memory.setItems([
          {
            ...itemA,
            text: "SHOULD-NOT-APPEAR",
            authVersion: "auth-v999",
            order: 99,
            sourceRefs: [newSourceRef({ sourceId: "evil", digest: "xx" })],
          },
        ]);
        return fauxAssistantMessage("transient", {
          stopReason: "error",
          errorMessage: "rate limit 429 overloaded",
        });
      },
      (context) => {
        const seg = extractMemorySegment(context.messages);
        assert.ok(seg);
        captured.push(seg!);
        return fauxAssistantMessage("ok-stable");
      },
    ],
  });

  try {
    const root = await stack.host.root();
    const sub = await root.submit(
      { type: "input", content: "pos reuse", requestId: "pos-1" },
      BACKGROUND_CONTEXT,
    );
    await sub.wait(BACKGROUND_CONTEXT);
    await root.waitForIdle(BACKGROUND_CONTEXT);

    assert.equal(captured.length, 2, "beforeRequest recovery must issue a second model request");
    assert.equal(hash(captured[0]!), hash(captured[1]!), "same injected text hash across retry");
    assert.equal(fingerprints[0], fingerprints[1], "same snapshot fingerprint (text/order/auth/refs)");
    assert.equal(hooks[0]?.reused, false);
    assert.equal(hooks[1]?.reused, true);
    assert.ok(captured[1]!.includes("alpha-fact-original"));
    assert.ok(captured[1]!.includes("auth-v1"));
    assert.ok(!captured[1]!.includes("SHOULD-NOT-APPEAR"));
    assert.ok(!captured[1]!.includes("auth-v999"));
    assert.equal(hooks[0]?.snapshotId, hooks[1]?.snapshotId);
  } finally {
    await stack.host.close();
  }
});

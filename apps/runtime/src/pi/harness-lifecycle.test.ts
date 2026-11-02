import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { ErrorCode } from "@exodus/contracts";
import { openPiHost, isWriterHeld, resumePiHost } from "./host.js";
import { basePromptExtension, pingExtension } from "./extensions.js";
import { BACKGROUND_CONTEXT, openTestStack, shortDir } from "./test-stack.js";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { buildRegistry } from "./extensions.js";

test("harness lifecycle: open, deliver, inspect, idle, close", async () => {
  const stack = await openTestStack({
    extensions: [basePromptExtension(), pingExtension()],
    responses: [fauxAssistantMessage("ready")],
  });
  try {
    const root = await stack.host.root();
    const before = await stack.host.inspect();
    assert.ok(before.scheduling === "running" || before.scheduling === "paused");

    const sub = await root.submit({ type: "input", content: "ping delivery", requestId: "del-1" }, BACKGROUND_CONTEXT);
    const settled = await sub.wait(BACKGROUND_CONTEXT);
    assert.ok(settled);
    await root.waitForIdle(BACKGROUND_CONTEXT);

    const after = await stack.host.inspect();
    assert.equal(after.tasks.filter((t) => t.record.state.status !== "terminal").length, 0);
  } finally {
    await stack.host.close();
  }
});

test("unique writer: second open on same sqlite path rejected", async () => {
  const dir = await shortDir("uniq-");
  const db = join(dir, "s.sqlite");
  const faux = fauxProvider();
  faux.setResponses([fauxAssistantMessage("x")]);
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = buildRegistry([basePromptExtension()]);
  const host = await openPiHost({
    storage: { kind: "sqlite", path: db },
    registry,
    harness: { models },
  });
  assert.equal(isWriterHeld(db), true);
  try {
    await assert.rejects(
      () =>
        openPiHost({
          storage: { kind: "sqlite", path: db },
          registry: buildRegistry(),
          harness: { models },
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal((err as Error & { code?: string }).code, ErrorCode.RUNTIME_INCOMPATIBLE);
        return /unique writer/.test(err.message);
      },
    );
  } finally {
    await host.close();
    assert.equal(isWriterHeld(db), false);
    await rm(dir, { recursive: true, force: true });
  }
});

test("resume: reopen sqlite reads same conversation id", async () => {
  const dir = await shortDir("resume-");
  const db = join(dir, "s.sqlite");
  let conversationId = "";
  {
    const stack = await openTestStack({
      extensions: [basePromptExtension()],
      responses: [fauxAssistantMessage("first")],
      sqlitePath: db,
    });
    try {
      const root = await stack.host.root();
      conversationId = String(root.id);
      const sub = await root.submit({ type: "input", content: "persist me", requestId: "res-1" }, BACKGROUND_CONTEXT);
      await sub.wait(BACKGROUND_CONTEXT);
      await root.waitForIdle(BACKGROUND_CONTEXT);
    } finally {
      await stack.host.close();
    }
  }
  {
    const faux = fauxProvider();
    faux.setResponses([fauxAssistantMessage("second")]);
    const models = createModels();
    models.setProvider(faux.provider);
    const host = await resumePiHost(db, {
      registry: buildRegistry([basePromptExtension()]),
      harness: { models },
    });
    try {
      host.harness.resume();
      const root = await host.root();
      assert.equal(String(root.id), conversationId);
      const page = await root.entries({}, 50, undefined, BACKGROUND_CONTEXT);
      assert.ok(page.items.length > 0);
    } finally {
      await host.close();
      await rm(dir, { recursive: true, force: true });
    }
  }
});

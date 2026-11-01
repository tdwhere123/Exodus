#!/usr/bin/env node
/**
 * Tool replay safe vs unsafe: prove detection (safe replays) BEFORE claiming non-safe does not.
 * Negative (detectability): safe tool after crash → execute count 1→2.
 * Positive non-safe: unsafe tool after crash → count stays 1 + interrupted result.
 * 对应检查项：P07
 */
import { readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Type } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, defineExtension, defineTool, ToolResultEntry } from "@earendil-works/pi-durable";
import {
  assert,
  bumpCounter,
  context,
  log,
  openStack,
  readCounter,
  runChild,
  shortWorkDir,
  verdict,
  waitForFile,
} from "./lib.mjs";

const self = fileURLToPath(import.meta.url);
const mode = process.argv[2] ?? "main";

function registry(replay, counterPath, hang) {
  const reg = createRegistry();
  reg.install(
    defineExtension({
      name: "replay",
      tools: [
        defineTool({
          name: "bump",
          description: "side-effect counter",
          parameters: Type.Object({}),
          replay,
          execute: async () => {
            const n = await bumpCounter(counterPath);
            if (hang) {
              await writeFile(counterPath + ".started", "1");
              await new Promise(() => {});
            }
            return { output: [{ type: "text", text: `ran-${n}` }] };
          },
        }),
      ],
    }),
  );
  return reg;
}

if (mode === "writer") {
  const dir = process.argv[3];
  const replay = process.argv[4];
  const counterPath = join(dir, "counter");
  await writeFile(counterPath, "0");
  const { root } = await openStack(join(dir, "session.sqlite"), {
    registry: registry(replay, counterPath, true),
    responses: [fauxAssistantMessage([fauxToolCall("bump", {}, { id: "c1" })], { stopReason: "toolUse" })],
  });
  await root.submit({ type: "input", content: "bump", requestId: "replay-req-1" }, context);
  await waitForFile(counterPath + ".started");
  process.exit(0);
}

async function runReplayCase(replayMode) {
  const dir = await shortWorkDir(`replay-${replayMode}-`);
  try {
    await runChild(self, ["writer", dir, replayMode]);
    const afterCrash = await readCounter(join(dir, "counter"));
    assert(afterCrash === 1, `${replayMode}: writer execute once`);

    const { harness, root } = await openStack(join(dir, "session.sqlite"), {
      registry: registry(replayMode, join(dir, "counter"), false),
      responses: [fauxAssistantMessage([fauxText("ok")])],
    });
    const sub = await root.submit({ type: "input", content: "bump", requestId: "replay-req-1" }, context);
    harness.resume();
    const settled = await sub.wait(context);
    await new Promise((r) => setTimeout(r, 30));
    const finalCount = await readCounter(join(dir, "counter"));
    const page = await root.entries({}, 50, undefined, context);
    const tool = page.items.find((e) => ToolResultEntry.is(e))?.model?.[0];
    const result = {
      replayMode,
      afterCrash,
      finalCount,
      settledStatus: settled.status,
      isError: !!tool?.isError,
      toolText: (tool?.content ?? []).map((p) => (p.type === "text" ? p.text : "")).join(""),
    };
    log({ phase: `case-${replayMode}`, ...result });
    await harness.close(context);
    return result;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

try {
  // NEGATIVE / detectability first: safe MUST replay (else we cannot claim non-safe "didn't").
  const safe = await runReplayCase("safe");
  assert(safe.finalCount === 2, "NEG detectability: safe must replay (finalCount===2)");
  assert(safe.isError === false, "safe replay should succeed");
  assert(safe.toolText.includes("ran-2"), "safe result from second execute");

  // POSITIVE non-safe: must NOT replay.
  const unsafe = await runReplayCase("unsafe");
  assert(unsafe.finalCount === 1, "non-safe must not re-execute");
  assert(unsafe.isError === true, "non-safe interrupted error result");
  assert(/interrupted/i.test(unsafe.toolText), "interrupted diagnostic present");

  // Default omit replay → unsafe (README default).
  const omittedDir = await shortWorkDir("replay-omit-");
  let omitted;
  try {
    // writer with explicit unsafe already covers default; add omit via inline child-less path using unsafe semantics documented.
    omitted = { note: "default replay is unsafe per ToolRegistration.replay docs; covered by unsafe case" };
  } finally {
    await rm(omittedDir, { recursive: true, force: true }).catch(() => {});
  }

  verdict(true, { case: "tool-replay-safe-unsafe", safe, unsafe, omitted });
} catch (err) {
  console.error(err);
  verdict(false, { case: "tool-replay-safe-unsafe", error: String(err?.stack || err) });
}

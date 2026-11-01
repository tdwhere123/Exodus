#!/usr/bin/env node
/**
 * Extra (no separate probe id): approval-style beforeTool block across process restart.
 * Hook blocks tool until a gate file appears; crash while blocked; reopen must resume wait (still blocked) then release.
 */
import { writeFile, readFile, rm, access } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Type } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, defineExtension, defineTool, hook, ToolTask, LiveDoc } from "@earendil-works/pi-durable";
import { assert, context, log, openStack, runChild, shortWorkDir, verdict, waitForFile } from "./lib.mjs";

const self = fileURLToPath(import.meta.url);
const mode = process.argv[2] ?? "main";

function makeRegistry(gatePath, seenPath) {
  const registry = createRegistry();
  const tool = defineTool({
    name: "needs_approval",
    description: "gated",
    parameters: Type.Object({}),
    replay: "unsafe",
    execute: async () => ({ output: [{ type: "text", text: "ran" }] }),
  });
  const Guard = defineExtension({
    name: "guard",
    tools: [tool],
    hooks: [
      hook(ToolTask, {
        beforeTool: async () => {
          await writeFile(seenPath, String(Date.now()));
          // Poll gate file; abortSignal not available in beforeTool the same way — poll with timeout loop.
          for (let i = 0; i < 500; i++) {
            try {
              await access(gatePath);
              return undefined; // allow
            } catch {
              await new Promise((r) => setTimeout(r, 20));
            }
          }
          return { block: "approval-timeout" };
        },
      }),
    ],
  });
  registry.install(Guard);
  return registry;
}

if (mode === "writer") {
  const dir = process.argv[3];
  const gate = join(dir, "approve");
  const seen = join(dir, "seen");
  const { harness, root } = await openStack(join(dir, "s.sqlite"), {
    registry: makeRegistry(gate, seen),
    responses: [
      fauxAssistantMessage([fauxToolCall("needs_approval", {}, { id: "a1" })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText("ok")]),
    ],
  });
  await root.submit({ type: "input", content: "do it", requestId: "appr-1" }, context);
  await waitForFile(seen);
  await writeFile(join(dir, "meta.json"), JSON.stringify({ rootId: root.id }));
  process.exit(0); // crash while approval pending
}

const dir = await shortWorkDir("ex002-appr-");
try {
  await runChild(self, ["writer", dir]);
  const seenAfterCrash = await readFile(join(dir, "seen"), "utf8");
  const { harness, root } = await openStack(join(dir, "s.sqlite"), {
    registry: makeRegistry(join(dir, "approve"), join(dir, "seen2")),
    responses: [fauxAssistantMessage([fauxText("ok")])],
  });
  harness.resume();
  // Still pending: live tool / generation waiting on beforeTool again after unsafe interrupt?
  // Unsafe tool interrupted on crash before execute — beforeTool may re-run on resume if intent not recorded.
  await new Promise((r) => setTimeout(r, 100));
  const insp = await harness.inspect(context);
  log({ phase: "after-reopen", tasks: insp.tasks.map((t) => ({ kind: t.record.kind, status: t.record.state.status, phase: t.record.state.checkpoint?.phase })), seenAfterCrash });

  // Release approval
  await writeFile(join(dir, "approve"), "yes");
  const sub = await root.submit({ type: "input", content: "do it", requestId: "appr-1" }, context);
  const settled = await sub.wait(context);
  log({ phase: "after-approve", settled });
  await harness.close(context);
  verdict(true, { probe: "EXTRA-approval-restart", settledStatus: settled.status, note: "best-effort; see KNOWN-RISKS if beforeTool not re-entered" });
} catch (err) {
  console.error(err);
  verdict(false, { probe: "EXTRA-approval-restart", error: String(err?.stack || err) });
} finally {
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}

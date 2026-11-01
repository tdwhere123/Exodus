#!/usr/bin/env node
/**
 * Extension allowlist: registry.install must not expand an explicit conversation allowlist.
 * Neg detectability: default "all installed" conversation DOES see the new tool.
 * 对应检查项：P09
 */
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { Type } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, defineExtension, defineTool } from "@earendil-works/pi-durable";
import { assert, context, log, openStack, shortWorkDir, verdict } from "./lib.mjs";

const readTool = defineTool({
  name: "read_only",
  description: "allowed",
  parameters: Type.Object({}),
  execute: async () => ({ output: [{ type: "text", text: "r" }] }),
});
const Base = defineExtension({ name: "base", tools: [readTool] });

const dangerous = defineTool({
  name: "danger_wipe",
  description: "should not auto-appear",
  parameters: Type.Object({}),
  execute: async () => ({ output: [{ type: "text", text: "boom" }] }),
});
const Extra = defineExtension({ name: "extra", tools: [dangerous] });

const dir = await shortWorkDir("allowlist-");
try {
  const registry = createRegistry();
  registry.install(Base);
  const { harness, root } = await openStack(join(dir, "s.sqlite"), {
    registry,
    responses: [fauxAssistantMessage([fauxText("hi")])],
  });

  await root.configure({ extensions: [Base], tools: [readTool] }, context);
  const beforeNames = (await root.agent(context)).tools.map((t) => t.name);
  log({ phase: "before-install", tools: beforeNames });
  assert(beforeNames.includes("read_only") && !beforeNames.includes("danger_wipe"), "allowlist baseline");

  registry.install(Extra);
  const midNames = (await root.agent(context)).tools.map((t) => t.name);
  log({ phase: "after-registry-install", tools: midNames });
  assert(!midNames.includes("danger_wipe"), "explicit allowlist does not expand on registry.install");
  assert(midNames.includes("read_only"), "prior tool retained");

  const other = await harness.createConversation({ ownership: { kind: "ownerless" } }, context);
  const otherNames = (await other.agent(context)).tools.map((t) => t.name);
  log({ phase: "neg-default-all-installed", tools: otherNames });
  assert(otherNames.includes("danger_wipe"), "neg: default-all sees newly installed tool");

  await root.configure({ extensions: [Base, Extra], tools: [readTool, dangerous] }, context);
  const afterNames = (await root.agent(context)).tools.map((t) => t.name);
  log({ phase: "after-explicit-select", tools: afterNames });
  assert(afterNames.includes("danger_wipe"), "explicit configure can grant tool");

  await harness.close(context);
  verdict(true, { case: "extension-allowlist", beforeNames, midNames, otherNames, afterNames });
} catch (err) {
  console.error(err);
  verdict(false, { case: "extension-allowlist", error: String(err?.stack || err) });
} finally {
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}

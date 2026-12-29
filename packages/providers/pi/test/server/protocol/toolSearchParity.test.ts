import {
  createToolSearchExtension,
  type ExtensionAPI,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { expect, it } from "@effect/vitest";
import { loadExtension } from "./mcpExtension.testkit.ts";

const prefix = "mcp__exodus__";
const matters = prefix + "exodus_matters";
const environment = prefix + "exodus_environment_read";
const hosts = prefix + "exodus_hosts_list";
const hidden = prefix + "exodus_follow_public_feed";
const metadata = {
  exodus_matters: { description: "List matters shared with you." },
  exodus_environment_read: { description: "Read this server's identity and preferences." },
  exodus_hosts_list: { description: "List execution hosts this Bot may use." },
  exodus_follow_public_feed: { description: "Shared matters and current environment." },
};
const catalog = Object.entries(metadata).map(([name, { description }]) => ({
  name: prefix + name,
  description,
  parameters: { type: "object", properties: {} },
  exposure: prefix + name === hidden ? "hidden" : prefix + name === hosts ? "direct" : "deferred",
}));
const base = ["tool_search", hosts];
const bytes = (active: string[]) =>
  new TextEncoder().encode(JSON.stringify(catalog.filter((tool) => active.includes(tool.name))))
    .length;

it("compares exact, repeated and natural queries against the same deferred catalog", async () => {
  let active = [...base];
  const tools: ToolDefinition[] = [];
  await createToolSearchExtension()({
    registerTool: (tool: ToolDefinition) => tools.push(tool),
    getAllTools: () => catalog,
    getActiveTools: () => active,
    setActiveTools: (names: string[]) => {
      active = names;
    },
  } as unknown as ExtensionAPI);
  const builtin = tools.find((tool) => tool.name === "tool_search")!;
  const bridge = await loadExtension(
    {
      EXODUS_PI_REQUIRE_GUARD: "1",
      EXODUS_PI_MCP_EXTENSION_PATH: "/fixture/bridge.ts",
      EXODUS_PI_TOOL_CEILING: JSON.stringify([...base, matters, environment]),
    },
    {
      platform: "win32",
      mcp: true,
      tools: Object.keys(metadata),
      context: () => new Response(null, { status: 204 }),
      directTools: ["exodus_hosts_list"],
      toolMetadata: metadata,
    },
  );
  const start = bridge.handlers.get("session_start") as (
    event: object,
    ctx: object,
  ) => Promise<void>;
  await start({}, { model: {} });
  expect(bridge.active).toEqual(base);
  const search = bridge.nativeTools.get("tool_search")!;
  for (const query of [
    "exodus_matters",
    "exodus_matters",
    "list shared matters and current environment",
    "exodus_hosts_list",
    "exodus_follow_public_feed",
  ]) {
    if (query.startsWith("list")) {
      active = [...base];
      bridge.active.splice(0, bridge.active.length, ...base);
    }
    const before = [...active];
    const previous = [...bridge.active];
    const pi = await builtin.execute(query, { query }, undefined, undefined, undefined as never);
    const host = (await search(query, { query })) as { content: Array<{ text: string }> };
    const added = active.filter((name) => !before.includes(name));
    const activated = bridge.active.filter((name) => !previous.includes(name));
    expect(pi.details).toEqual({ loaded: added });
    expect([...active, ...bridge.active]).not.toContain(hidden);
    if (query === "exodus_matters" && !previous.includes(matters)) {
      expect(activated).toEqual([matters]);
      expect(added).toContain(matters);
      expect(added).toContain(environment);
      expect(bytes(active)).toBeGreaterThan(bytes(bridge.active));
    } else if (query.startsWith("list")) {
      expect(added).toEqual(expect.arrayContaining([matters, environment]));
      expect(activated).toEqual(expect.arrayContaining([matters, environment]));
    } else {
      expect(added).toEqual([]);
      expect(activated).toEqual([]);
      expect(pi.content[0]).toMatchObject({ text: expect.stringContaining("No matching tools") });
      expect(host.content[0]?.text).toContain(
        query === "exodus_follow_public_feed" ? "No matching tools" : "[already active]",
      );
    }
  }
});

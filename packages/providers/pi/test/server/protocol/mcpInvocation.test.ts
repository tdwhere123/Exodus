import { assert, it } from "@effect/vitest";
import { loadMcpBridge } from "../mcpBridge.testkit.ts";

it("sends the Pi tool-call identity as transport metadata and preserves model arguments", async () => {
  const bridge = await loadMcpBridge({ modern: true, toolSearchAvailable: true });
  await bridge.handlers.get("session_start")!(
    { systemPrompt: "" },
    {
      model: { api: "anthropic-messages" },
      ui: { notify: assert.fail },
    },
  );
  const tool = bridge.tools.find((entry) => entry.name === "mcp__exodus__preview_snapshot");
  assert.isDefined(tool);
  const args = { view: "current" };
  await tool!.execute("pi-call-original", args);
  await tool!.execute("pi-call-original", args);
  await tool!.execute("pi-call-independent", args);
  const calls = bridge.requests.flatMap((request, index) =>
    request.method === "tools/call" ? [{ request, transport: bridge.transports[index] }] : [],
  );
  assert.deepEqual(
    calls.map(({ transport }) => transport?.toolCallId),
    ["pi-call-original", "pi-call-original", "pi-call-independent"],
  );
  assert.deepEqual(
    calls.map(({ request }) => request.params),
    Array.from({ length: 3 }, () => ({
      name: "preview_snapshot",
      arguments: args,
    })),
  );
  assert.isTrue(
    bridge.requests.every(
      (request, index) =>
        request.method === "tools/call" || bridge.transports[index]?.toolCallId === undefined,
    ),
  );
});

import { assert } from "@effect/vitest";
import { type BotId, RequestId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import type { DiscoveryIo } from "../../../src/access/external-mcp/discovery.ts";
import { makeExternalMcpRegistry } from "../../../src/access/external-mcp/registry.ts";

// Only DNS and upstream MCP transport are replaced. Grants live in the host database.
export function makeBookMcpFixture() {
  let calls = 0;
  const reply = ({ body }: Parameters<DiscoveryIo["send"]>[0]) => {
    assert(body);
    const req = JSON.parse(body);
    if (req.method === "tools/call") {
      calls++;
      assert.deepEqual(req.params, { name: "find", arguments: { query: "Penguin" } });
    }
    const result =
      req.method === "initialize"
        ? { protocolVersion: "2025-11-25", capabilities: { tools: {} } }
        : req.method === "tools/list"
          ? {
              tools: [
                {
                  name: "find",
                  inputSchema: {
                    type: "object",
                    properties: { query: { type: "string" } },
                  },
                },
              ],
            }
          : { content: [{ type: "text", text: "catalog-result" }] };
    return {
      status: req.method === "notifications/initialized" ? 202 : 200,
      headers: { "content-type": "application/json" },
      body: new TextEncoder().encode(JSON.stringify({ jsonrpc: "2.0", id: req.id, result })),
    };
  };
  const io: DiscoveryIo = {
    resolve: () => Effect.succeed(["93.184.216.34"]),
    send: (input) => Effect.sync(() => reply(input)),
  };
  const configure = Effect.fn("Books.configure")(function* (botId: BotId, automation = false) {
    const registry = yield* makeExternalMcpRegistry(io);
    const serverId = "books";
    yield* registry.change({
      serverId,
      requestId: RequestId.make("config"),
      expectedVersion: 0,
      change: {
        kind: "configure",
        name: "Books",
        endpoint: "https://books.example/mcp",
        credential: null,
      },
    });
    yield* registry.change({
      serverId,
      requestId: RequestId.make("check"),
      expectedVersion: 1,
      change: { kind: "check" },
    });
    yield* registry.change({
      serverId,
      requestId: RequestId.make("grant"),
      expectedVersion: 2,
      change: { kind: "grant", botId, tools: ["find"], ...(automation ? { automation } : {}) },
    });
    return registry;
  });
  return {
    io,
    configure,
    get calls() {
      return calls;
    },
  };
}

// @effect-diagnostics nodeBuiltinImport:off -- exercise the production HTTP reader on a synthetic loopback server.
import * as NodeHttp from "node:http";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { discoverTools, type DiscoveryIo } from "../../../src/access/external-mcp/discovery.ts";
import { pinnedOutboundFetch } from "../../../src/platform/http/outboundUrlGuard.ts";

it.live(
  "closes an open SSE reply after the tool result, ignores notifications and caps the stream before decoding",
  () =>
    Effect.gen(function* () {
      let oversized = false;
      let deletes = 0;
      const server = yield* Effect.acquireRelease(
        Effect.promise(
          () =>
            new Promise<NodeHttp.Server>((resolve) => {
              const listener = NodeHttp.createServer((request, response) => {
                request.resume();
                if (request.method === "DELETE") {
                  deletes++;
                  response.writeHead(204).end();
                  return;
                }
                if (request.headers["mcp-session-id"] === undefined) {
                  response
                    .writeHead(200, {
                      "content-type": "application/json",
                      "mcp-session-id": "fixture",
                    })
                    .end(
                      '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-11-25","capabilities":{"tools":{}}}}',
                    );
                  return;
                }
                let message = "";
                request.on("data", (chunk) => {
                  message += chunk.toString();
                });
                request.on("end", () => {
                  if (message.includes("notifications/initialized")) {
                    response.writeHead(202).end();
                    return;
                  }
                  response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
                  response.write(
                    'data: {"jsonrpc":"2.0","method":"notifications/progress"}\r\n\r\n',
                  );
                  if (oversized) response.write(":" + ".".repeat(524288) + "\n\n");
                  response.write(
                    'data: {"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"books","description":"List books","inputSchema":{"type":"object"}}]}}\n\n',
                  );
                  // Deliberately never end the SSE response.
                });
              });
              listener.listen(0, "127.0.0.1", () => resolve(listener));
            }),
        ),
        (listener) =>
          Effect.promise(
            () =>
              new Promise<void>((resolve) => {
                listener.close(() => resolve());
                listener.closeAllConnections();
              }),
          ),
      );
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing port");
      const io: DiscoveryIo = {
        resolve: () => Effect.succeed(["93.184.216.34"]),
        send: (input) =>
          pinnedOutboundFetch({
            ...input,
            url: "http://127.0.0.1:" + address.port,
            addresses: ["127.0.0.1"],
          }),
      };
      const discover = discoverTools(
        "https://books.example/mcp",
        null,
        undefined,
        Effect.succeed(true),
        io,
      );
      expect(yield* discover).toMatchObject([{ name: "books", description: "List books" }]);
      expect(deletes).toBe(1);
      oversized = true;
      expect(yield* Effect.flip(discover)).toBe("unavailable");
      expect(deletes).toBe(2);
    }),
);

// @effect-diagnostics nodeBuiltinImport:off - this fixture controls HTTP response sockets and their timing.
import * as NodeHttp from "node:http";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeWS from "@effect/platform-node/NodeWS";

interface ModelToolCall {
  readonly id: string;
  readonly name: string;
  readonly arguments: Readonly<Record<string, unknown>>;
}

type ModelStreamChunk = (
  | { readonly text: string }
  | { readonly toolCalls: ReadonlyArray<ModelToolCall> }
) & { readonly delayMs?: number };

// @effect-diagnostics-next-line globalDate:off -- The raw HTTP write and the receiver's live Effect Clock share a wall-clock epoch.
const frameWrittenAt = () => Date.now();

export type ModelFrameWritten =
  | { readonly kind: "chunk"; readonly index: number; readonly at: number }
  | { readonly kind: "finished"; readonly at: number };

export type ModelReply = (
  | {
      readonly chunks: ReadonlyArray<ModelStreamChunk>;
      readonly finishDelayMs?: number;
      readonly promptTokens?: number;
      readonly disconnect?: true;
      readonly onFrameWritten?: (frame: ModelFrameWritten) => void;
    }
  | { readonly status: number; readonly message: string }
  | { readonly json: Readonly<Record<string, unknown>> }
) & { readonly path?: string; readonly beforeReply?: () => Promise<void> };

interface CapturedModelRequest {
  readonly method: string | undefined;
  readonly url: string | undefined;
  readonly headers: NodeHttp.IncomingHttpHeaders;
  readonly rawHeaders: ReadonlyArray<string>;
  readonly rawBody: string;
  readonly body: unknown;
  readonly disconnected: Promise<boolean>;
}

function sendError(response: NodeHttp.ServerResponse, status: number, message: string) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify({ error: { message } }));
}

async function streamCompletion(
  response: NodeHttp.ServerResponse,
  reply: Extract<ModelReply, { chunks: unknown }>,
  request: CapturedModelRequest,
  requestNumber: number,
  signal: AbortSignal,
) {
  const model = (request.body as { model?: string }).model;
  const envelope = {
    id: `chatcmpl-local-${requestNumber}`,
    object: "chat.completion.chunk",
    created: 0,
    model,
  };
  const write = (delta: object, finishReason: string | null = null) =>
    response.write(
      `data: ${JSON.stringify({ ...envelope, choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`,
    );
  response.writeHead(200, { "content-type": "text/event-stream" });
  write({ role: "assistant" });

  let toolIndex = 0;
  for (const [index, chunk] of reply.chunks.entries()) {
    if (chunk.delayMs !== undefined) {
      await NodeTimersPromises.setTimeout(chunk.delayMs, undefined, { signal });
    }
    write(
      "text" in chunk
        ? { content: chunk.text }
        : {
            tool_calls: chunk.toolCalls.map((call) => ({
              index: toolIndex++,
              id: call.id,
              type: "function",
              function: { name: call.name, arguments: JSON.stringify(call.arguments) },
            })),
          },
    );
    reply.onFrameWritten?.({ kind: "chunk", index, at: frameWrittenAt() });
  }
  if (reply.finishDelayMs !== undefined) {
    await NodeTimersPromises.setTimeout(reply.finishDelayMs, undefined, { signal });
  }
  if (reply.disconnect) {
    // Flush queued frames, then close the socket without an HTTP chunk terminator.
    await new Promise<void>((resolve) => response.write(": disconnect\n\n", () => resolve()));
    response.socket?.end();
    return;
  }
  write({}, toolIndex > 0 ? "tool_calls" : "stop");
  response.write(
    `data: ${JSON.stringify({
      ...envelope,
      choices: [],
      usage: {
        prompt_tokens: reply.promptTokens ?? 10,
        completion_tokens: 5,
        total_tokens: (reply.promptTokens ?? 10) + 5,
      },
    })}\n\n`,
  );
  response.end("data: [DONE]\n\n");
  reply.onFrameWritten?.({ kind: "finished", at: frameWrittenAt() });
}

export async function startLocalModelEndpoint(...initialReplies: ReadonlyArray<ModelReply>) {
  const replies = [...initialReplies];
  const requests: CapturedModelRequest[] = [];
  const server = NodeHttp.createServer((incoming, response) => {
    const controller = new AbortController();
    const { promise: disconnected, resolve } = Promise.withResolvers<boolean>();
    response.once("close", () => {
      controller.abort();
      resolve(!response.writableFinished);
    });
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const rawBody = Buffer.concat(chunks).toString("utf8");
      const request = {
        method: incoming.method,
        url: incoming.url,
        headers: incoming.headers,
        rawHeaders: incoming.rawHeaders,
        rawBody,
        body: JSON.parse(rawBody) as unknown,
        disconnected,
      };
      requests.push(request);
      const expectedPath = replies[0]?.path ?? "/v1/chat/completions";
      if (request.method !== "POST" || request.url !== expectedPath) {
        sendError(response, 404, `Expected POST ${expectedPath}`);
        return;
      }
      const reply = replies.shift();
      await reply?.beforeReply?.();
      if (reply === undefined) {
        sendError(response, 400, "No scripted response for this request");
      } else if ("status" in reply) {
        sendError(response, reply.status, reply.message);
      } else if ("json" in reply) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(reply.json));
      } else {
        await streamCompletion(response, reply, request, requests.length, controller.signal);
      }
    })().catch((error: unknown) => {
      if (controller.signal.aborted) return;
      if (response.headersSent) response.destroy();
      else sendError(response, 400, String(error));
    });
  });
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolveListen();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Expected a TCP listener");

  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    get requestCount() {
      return requests.length;
    },
    requests: requests as ReadonlyArray<CapturedModelRequest>,
    enqueue: (...next: ReadonlyArray<ModelReply>) => replies.push(...next),
    async [Symbol.asyncDispose]() {
      await new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
        server.closeAllConnections();
      });
    },
  };
}

export async function startLocalCodexEndpoint() {
  let httpRequests = 0;
  let responseCreates = 0;
  const upgrade = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const connected = Promise.withResolvers<void>();
  const server = NodeHttp.createServer((_request, response) => {
    httpRequests++;
    sendError(response, 400, "Unexpected Codex SSE request");
  });
  const ws = new NodeWS.WebSocketServer({
    server,
    verifyClient: (_info, done) => {
      upgrade.resolve();
      void release.promise.then(() => done(true));
    },
  });
  ws.on("connection", (socket) => {
    connected.resolve();
    socket.on("message", (message) => {
      if (String(message).includes('"type":"response.create"')) responseCreates++;
      socket.close(1011, "Unexpected Codex request frame");
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Expected a TCP listener");
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    upgrade: upgrade.promise,
    connected: connected.promise,
    releaseHandshake: release.resolve,
    get httpRequests() {
      return httpRequests;
    },
    get responseCreates() {
      return responseCreates;
    },
    async [Symbol.asyncDispose]() {
      release.resolve();
      for (const client of ws.clients) client.terminate();
      ws.close();
      server.closeAllConnections();
      await server[Symbol.asyncDispose]();
    },
  };
}

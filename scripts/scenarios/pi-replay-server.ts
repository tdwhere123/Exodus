// @effect-diagnostics nodeBuiltinImport:off - local loopback HTTP fixture for scenario runs.
import * as NodeHttp from "node:http";
import * as NodeTimersPromises from "node:timers/promises";

export interface ScenarioReplayServer {
  readonly baseUrl: string;
  readonly close: () => Promise<void>;
}

interface ReplayChunk {
  readonly text: string;
  readonly delayMs?: number;
}

function chunksForModel(model: string, userText: string): ReadonlyArray<ReplayChunk> {
  const bare = model.includes("/") ? (model.split("/").pop() ?? model) : model;
  if (bare === "multi-turn") {
    return [{ text: `Recorded reply: ${userText.slice(0, 80)}`, delayMs: 10 }];
  }
  if (bare === "command-output") {
    return [{ text: 'Command output: {"ok":true,"items":[1,2,3]}', delayMs: 20 }];
  }
  if (bare === "todo-list") {
    return [
      { text: "- [x] Inspect repository\n", delayMs: 20 },
      { text: "- [x] Run verification\n", delayMs: 20 },
      { text: "- [ ] Report summary\n", delayMs: 20 },
    ];
  }
  if (bare === "question" || bare === "approval") {
    // Streams slowly so mid-turn stop/cancel scenarios have time to act.
    return [
      { text: "Working on your request...\n", delayMs: 200 },
      { text: "Still processing...\n", delayMs: 15_000 },
      { text: "Done.", delayMs: 50 },
    ];
  }
  // Default: "showcase" — streams long enough for Stop generation assertions and matches
  // replay-turn-streams.e2e.ts expectations.
  return [
    { text: "The project has a single math module ", delayMs: 100 },
    { text: "with `sum` ready for inspection.\n\n", delayMs: 1200 },
    { text: "## Done\n\n", delayMs: 1200 },
    { text: "I reviewed `src/math.ts` and the checks pass.\n\n", delayMs: 800 },
    { text: "This turn is a replay.", delayMs: 400 },
  ];
}

function extractLastUserText(body: unknown): string {
  if (!body || typeof body !== "object") return "";
  const messages = (body as { messages?: unknown }).messages;
  if (!Array.isArray(messages)) return "";
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as { role?: unknown; content?: unknown } | undefined;
    if (m?.role === "user") {
      if (typeof m.content === "string") return m.content;
      if (Array.isArray(m.content)) {
        return m.content
          .map((p) =>
            p && typeof p === "object" && typeof (p as { text?: unknown }).text === "string"
              ? (p as { text: string }).text
              : "",
          )
          .join("");
      }
    }
  }
  return "";
}

export async function startScenarioReplayServer(): Promise<ScenarioReplayServer> {
  let reqSeq = 0;
  const server = NodeHttp.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      void (async () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        let parsed: Record<string, unknown> = {};
        try {
          parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
        } catch {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message: "Invalid JSON" } }));
          return;
        }

        const model = typeof parsed.model === "string" ? parsed.model : "showcase";
        const stream = parsed.stream !== false;
        const userText = extractLastUserText(parsed);
        const replyChunks = chunksForModel(model, userText);
        const id = `chatcmpl-scenario-${++reqSeq}`;

        if (!stream) {
          const content = replyChunks.map((c) => c.text).join("");
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              id,
              object: "chat.completion",
              created: 0,
              model,
              choices: [
                { index: 0, message: { role: "assistant", content }, finish_reason: "stop" },
              ],
              usage: { prompt_tokens: 16, completion_tokens: 24, total_tokens: 40 },
            }),
          );
          return;
        }

        const controller = new AbortController();
        res.once("close", () => {
          if (!res.writableFinished) controller.abort();
        });

        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });

        const envelope = {
          id,
          object: "chat.completion.chunk",
          created: 0,
          model,
        };
        const writeChunk = (delta: Record<string, unknown>, finishReason: string | null = null) => {
          if (res.writableEnded || controller.signal.aborted) return;
          res.write(
            `data: ${JSON.stringify({ ...envelope, choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`,
          );
        };

        writeChunk({ role: "assistant" });
        try {
          for (const chunk of replyChunks) {
            if (chunk.delayMs !== undefined && chunk.delayMs > 0) {
              await NodeTimersPromises.setTimeout(chunk.delayMs, undefined, {
                signal: controller.signal,
              });
            }
            writeChunk({ content: chunk.text });
          }
          writeChunk({}, "stop");
          if (!res.writableEnded) {
            res.write(
              `data: ${JSON.stringify({ ...envelope, choices: [], usage: { prompt_tokens: 16, completion_tokens: 24, total_tokens: 40 } })}\n\n`,
            );
            res.write("data: [DONE]\n\n");
            res.end();
          }
        } catch {
          if (!res.writableEnded) res.end();
        }
      })();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Scenario replay server failed to bind loopback port.");
  }
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

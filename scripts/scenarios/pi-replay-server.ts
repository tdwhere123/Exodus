// @effect-diagnostics nodeBuiltinImport:off - local loopback HTTP fixture for scenario runs.
import * as NodeHttp from "node:http";
import * as NodeTimersPromises from "node:timers/promises";

export interface ScenarioReplayServer {
  readonly baseUrl: string;
  readonly close: () => Promise<void>;
}

interface ReplayToolCall {
  readonly id: string;
  readonly name: string;
  readonly arguments: Readonly<Record<string, unknown>>;
}

type ReplayChunk =
  | { readonly text: string; readonly delayMs?: number }
  | { readonly toolCalls: ReadonlyArray<ReplayToolCall>; readonly delayMs?: number };

const COMMAND_OUTPUT_CMD = String.raw`printf '{"stdout":"line 1\n行 2 🚀","stderr":"é warning","interrupted":false,"%s":"%s"}\n' requestId keep-me`;

function toolResultsSinceLastUser(body: Record<string, unknown>): string[] {
  const messages = body.messages;
  if (!Array.isArray(messages)) return [];
  const results: string[] = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as { role?: unknown; content?: unknown } | undefined;
    if (m?.role === "user") break;
    if (m?.role === "tool") {
      if (typeof m.content === "string") {
        results.push(m.content);
      } else if (Array.isArray(m.content)) {
        results.push(
          m.content
            .map((p) =>
              p && typeof p === "object" && typeof (p as { text?: unknown }).text === "string"
                ? (p as { text: string }).text
                : "",
            )
            .join(""),
        );
      } else {
        results.push("");
      }
    }
  }
  return results;
}

function hasToolResultSinceLastUser(body: Record<string, unknown>): boolean {
  return toolResultsSinceLastUser(body).length > 0;
}

function advertisedToolNames(body: Record<string, unknown>): Set<string> {
  const names = new Set<string>();
  const tools = body.tools;
  if (!Array.isArray(tools)) return names;
  for (const t of tools) {
    if (!t || typeof t !== "object") continue;
    const fn = (t as { function?: { name?: unknown }; name?: unknown }).function;
    const name = typeof fn?.name === "string" ? fn.name : (t as { name?: unknown }).name;
    if (typeof name === "string") names.add(name);
  }
  return names;
}

function extractLastUserText(body: Record<string, unknown>): string {
  const messages = body.messages;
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

function chunksForRequest(
  model: string,
  body: Record<string, unknown>,
  reqSeq: number,
): ReadonlyArray<ReplayChunk> {
  const bare = model.includes("/") ? (model.split("/").pop() ?? model) : model;
  const afterTool = hasToolResultSinceLastUser(body);
  const tools = advertisedToolNames(body);
  const userText = extractLastUserText(body);

  if (bare === "multi-turn") {
    return [{ text: `Recorded reply: ${userText.slice(0, 80)}`, delayMs: 10 }];
  }

  if (bare === "command-output") {
    const toolResults = toolResultsSinceLastUser(body);
    if (toolResults.length === 0 && tools.has("bash")) {
      return [
        {
          toolCalls: [
            {
              id: `call_cmd_${reqSeq}`,
              name: "bash",
              arguments: { command: COMMAND_OUTPUT_CMD },
            },
          ],
          delayMs: 20,
        },
      ];
    }
    // On Linux container hosts without systemd cgroup v2 delegation, PhysicalResourceAdmission
    // refuses bash with 503 containment_unavailable. Fall back to Pi's bounded_read tool on
    // command-output.json so the UI still renders a real tool result containing the literal JSON.
    const latestResult = toolResults[0] ?? "";
    if (
      toolResults.length === 1 &&
      latestResult.includes("containment_unavailable") &&
      tools.has("read")
    ) {
      return [
        {
          toolCalls: [
            {
              id: `call_cmd_read_${reqSeq}`,
              name: "read",
              arguments: { path: "command-output.json" },
            },
          ],
          delayMs: 20,
        },
      ];
    }
    return [{ text: "The command printed one JSON line.", delayMs: 20 }];
  }

  if (bare === "approval") {
    if (!afterTool && tools.has("bash")) {
      return [
        {
          toolCalls: [
            {
              id: `call_approve_${reqSeq}`,
              name: "bash",
              arguments: { command: "echo approved-replay-action" },
            },
          ],
          delayMs: 20,
        },
      ];
    }
    return [{ text: "Approved action completed.", delayMs: 20 }];
  }

  if (bare === "question") {
    if (!afterTool) {
      const askTool = [...tools].find((name) => /ask_user/i.test(name));
      if (askTool) {
        return [
          {
            toolCalls: [
              {
                id: `call_question_${reqSeq}`,
                name: askTool,
                arguments: { question: "Which option should we proceed with?" },
              },
            ],
            delayMs: 20,
          },
        ];
      }
      if (tools.has("bash")) {
        return [
          {
            toolCalls: [
              {
                id: `call_question_${reqSeq}`,
                name: "bash",
                arguments: { command: "echo replay-question-check" },
              },
            ],
            delayMs: 20,
          },
        ];
      }
    }
    return [{ text: "Thanks for the answer.", delayMs: 20 }];
  }

  if (bare === "todo-list") {
    return [
      { text: "- [x] Inspect repository\n", delayMs: 20 },
      { text: "- [x] Run verification\n", delayMs: 20 },
      { text: "- [ ] Report summary\n", delayMs: 20 },
    ];
  }

  // Default: "showcase" — streams text, runs a real read tool call when available so tool calls
  // are visible in the timeline, and finishes with "This turn is a replay."
  if (!afterTool && tools.has("read")) {
    return [
      { text: "The project has a single math module ", delayMs: 80 },
      { text: "with `sum` ready for inspection.\n\n", delayMs: 500 },
      {
        toolCalls: [
          {
            id: `call_read_${reqSeq}`,
            name: "read",
            arguments: { path: "src/math.ts" },
          },
        ],
        delayMs: 300,
      },
    ];
  }

  if (afterTool) {
    return [
      { text: "## Done\n\n", delayMs: 400 },
      { text: "I reviewed `src/math.ts` and the checks pass.\n\n", delayMs: 500 },
      { text: "This turn is a replay.", delayMs: 300 },
    ];
  }

  return [
    { text: "The project has a single math module ", delayMs: 80 },
    { text: "with `sum` ready for inspection.\n\n", delayMs: 800 },
    { text: "## Done\n\n", delayMs: 800 },
    { text: "I reviewed `src/math.ts` and the checks pass.\n\n", delayMs: 600 },
    { text: "This turn is a replay.", delayMs: 300 },
  ];
}

export async function startScenarioReplayServer(): Promise<ScenarioReplayServer> {
  let reqSeq = 0;
  const server = NodeHttp.createServer((req, res) => {
    req.socket?.setNoDelay(true);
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

        const seq = ++reqSeq;
        const model = typeof parsed.model === "string" ? parsed.model : "showcase";
        const stream = parsed.stream !== false;
        const replyChunks = chunksForRequest(model, parsed, seq);
        const id = `chatcmpl-scenario-${seq}`;

        if (!stream) {
          const content = replyChunks
            .filter((c): c is { readonly text: string; readonly delayMs?: number } => "text" in c)
            .map((c) => c.text)
            .join("");
          const toolCalls = replyChunks.flatMap((c) => ("toolCalls" in c ? c.toolCalls : []));
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              id,
              object: "chat.completion",
              created: 0,
              model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: "assistant",
                    content: content || null,
                    ...(toolCalls.length > 0
                      ? {
                          tool_calls: toolCalls.map((call) => ({
                            id: call.id,
                            type: "function",
                            function: {
                              name: call.name,
                              arguments: JSON.stringify(call.arguments),
                            },
                          })),
                        }
                      : {}),
                  },
                  finish_reason: toolCalls.length > 0 ? "tool_calls" : "stop",
                },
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
        res.flushHeaders();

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
        let toolIndex = 0;
        try {
          for (const chunk of replyChunks) {
            if (chunk.delayMs !== undefined && chunk.delayMs > 0) {
              await NodeTimersPromises.setTimeout(chunk.delayMs, undefined, {
                signal: controller.signal,
              });
            }
            if ("text" in chunk) {
              writeChunk({ content: chunk.text });
            } else {
              writeChunk({
                tool_calls: chunk.toolCalls.map((call) => ({
                  index: toolIndex++,
                  id: call.id,
                  type: "function",
                  function: { name: call.name, arguments: JSON.stringify(call.arguments) },
                })),
              });
            }
          }
          writeChunk({}, toolIndex > 0 ? "tool_calls" : "stop");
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

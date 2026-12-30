// @effect-diagnostics nodeBuiltinImport:off - suite registration needs the artifact availability synchronously.
import { describe, expect, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { ExecutionAppThread, ExecutionProviderThread } from "@exodus/contracts/execution";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import type { ProviderAdapterV2SessionRuntime } from "../../../src/execution/policy/runtime/providerRuntimeTypes.ts";
import { openAgentRuntimeSession } from "../../../src/execution/sessions/bridge/openAgentRuntimeSession.ts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as NodeFS from "node:fs";

import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

type PiTestHarness = Effect.Success<ReturnType<typeof makePiTestHarness>>;
const threadId = ThreadId.make("local-pi-thread");

function nativeSessionFile(thread: ExecutionProviderThread) {
  const file = thread.nativeThreadRef?.nativeId;
  if (file == null) throw new Error(`Pi thread ${thread.id} has no native session file`);
  return file;
}

const openPiThread = Effect.fn("PiCompatibility.openThread")(function* (
  harness: PiTestHarness,
  existing?: ExecutionProviderThread,
) {
  const id = existing?.appThreadId ?? threadId;
  const modelSelection = {
    instanceId: harness.instanceId,
    model: harness.model,
    options: [{ id: "thinking", value: "high" }],
  };
  const runtimePolicy = {
    cwd: harness.cwd,
    runtimeMode: "full-access",
    interactionMode: "default",
  } as const;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const runtime = yield* openAgentRuntimeSession({
    driver: harness.instance.driverKind,
    instanceId: harness.instanceId,
    runtimeDriver: harness.runtimeDriver,
    idAllocator,
    openInput: {
      threadId: id,
      providerSessionId: ProviderSessionId.make(`local-pi-session-${id}`),
      modelSelection,
      runtimePolicy,
      ...(existing && { initialNativeThreadId: nativeSessionFile(existing) }),
    },
  });
  const thread = existing
    ? yield* runtime.resumeThread({ providerThread: existing })
    : yield* runtime.ensureThread({ threadId: id, modelSelection, runtimePolicy });
  const now = yield* DateTime.now;
  const appThread = {
    id,
    projectId: ProjectId.make("local-pi-project"),
    title: "Local Pi contract",
    createdBy: "user",
    creationSource: "web",
    providerInstanceId: harness.instanceId,
    modelSelection,
    runtimeMode: runtimePolicy.runtimeMode,
    interactionMode: runtimePolicy.interactionMode,
    branch: null,
    worktreePath: null,
    activeProviderThreadId: thread.id,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  } satisfies ExecutionAppThread;
  return { runtime, thread, appThread, modelSelection, runtimePolicy };
});

const startTurn = Effect.fn("PiCompatibility.startTurn")(function* (
  session: Effect.Success<ReturnType<typeof openPiThread>>,
  text: string,
  ordinal = 1,
) {
  const threadId = session.appThread.id;
  const runId = RunId.make(`${threadId}-run-${ordinal}`);
  yield* session.runtime.startTurn({
    appThread: session.appThread,
    threadId,
    providerThread: session.thread,
    runId,
    runOrdinal: ordinal,
    providerTurnOrdinal: ordinal,
    attemptId: RunAttemptId.make(`${runId}-attempt`),
    rootNodeId: NodeId.make(`${runId}-root`),
    message: {
      messageId: MessageId.make(`${runId}-message`),
      text,
      attachments: [],
      createdBy: "user",
      creationSource: "web",
    },
    modelSelection: session.modelSelection,
    runtimePolicy: session.runtimePolicy,
  });
});

const collectTurn = (runtime: ProviderAdapterV2SessionRuntime) =>
  runtime.events.pipe(
    Stream.takeUntil((event) => event.type === "turn.settled"),
    Stream.runCollect,
  );

const nestedReadExtension = `
import { Type } from "typebox";
export default function (pi) {
  pi.registerTool({
    name: "read_contract_fixture",
    label: "Read contract fixture",
    description: "Read the local contract fixture through a nested tool call.",
    parameters: Type.Object({}),
    async execute(_id, _input, _signal, _onUpdate, ctx) {
      const { result, isError } = await ctx.executeTool("read", { path: "note.txt" });
      return { ...result, isError };
    },
  });
}
`;

const readFixture = (id: string, path: string) => ({ id, name: "read", arguments: { path } });
const userMessage = (text: string) => ({
  role: "user",
  content: [{ type: "text", text }],
});

describe("Pinned Pi RPC compatibility", () => {
  it.live.each([
    { scenario: "alone", sibling: false, terminateBoth: false, followUp: false, requests: 1 },
    {
      scenario: "with another tool",
      sibling: true,
      terminateBoth: false,
      followUp: false,
      requests: 2,
    },
    {
      scenario: "with two terminating tools",
      sibling: true,
      terminateBoth: true,
      followUp: false,
      requests: 1,
    },
    {
      scenario: "with an extension follow-up",
      sibling: false,
      terminateBoth: false,
      followUp: true,
      requests: 2,
    },
  ])("settles a terminating tool $scenario after $requests request(s)", (sample) =>
    Effect.gen(function* () {
      const calls = [
        { id: "call_finish", name: "finish_turn_tool", arguments: {} },
        ...(sample.sibling ? [{ id: "call_sibling", name: "sibling_tool", arguments: {} }] : []),
      ];
      const harness = yield* makePiTestHarness({
        extensionSource: `
          import { Type } from "typebox";
          export default function (pi) {
            for (const name of ["finish_turn_tool", "sibling_tool"]) {
              pi.registerTool({
                name, label: name, description: name, parameters: Type.Object({}),
                async execute() {
                  return {
                    content: [{ type: "text", text: name + " executed" }], details: { name },
                    terminate: name === "finish_turn_tool" || ${sample.terminateBoth},
                  };
                },
              });
            }
            let followUp = ${sample.followUp};
            pi.on("agent_before_settle", () => {
              if (!followUp) return;
              followUp = false;
              return {
                entries: [{ type: "custom_message", customType: "verify-tool",
                  content: "Verify the tool result.", display: false }],
                continue: true,
              };
            });
          }
        `,
        replies: [
          { chunks: [{ toolCalls: calls }] },
          ...(sample.requests === 2 ? [{ chunks: [{ text: "Continued after tool" }] }] : []),
          { chunks: [{ text: "Independent next turn" }] },
        ],
      });
      const session = yield* openPiThread(harness);
      yield* startTurn(session, "Use the terminating tool");
      const events = yield* collectTurn(session.runtime).pipe(Effect.timeout("15 seconds"));
      for (const call of calls) {
        expect(events).toContainEqual(
          expect.objectContaining({
            type: "tool.completed",
            toolCallId: call.id,
            isError: false,
            outputText: call.name + " executed",
          }),
        );
      }
      expect(harness.endpoint.requestCount).toBe(sample.requests);
      expect(events.at(-1)).toMatchObject({
        type: "turn.settled",
        outcome: "completed",
        providerTurnOrdinal: 1,
        tokenUsage: { inputTokens: 10 * sample.requests, outputTokens: 5 * sample.requests },
        ...(sample.requests === 2 ? { assistantText: "Continued after tool" } : {}),
      });
      if (sample.followUp) {
        expect(harness.endpoint.requests[1]?.body).toMatchObject({
          messages: expect.arrayContaining([userMessage("Verify the tool result.")]),
        });
      }
      yield* startTurn(session, "Next turn", 2);
      const next = yield* collectTurn(session.runtime).pipe(Effect.timeout("15 seconds"));
      expect(next.at(-1)).toMatchObject({
        type: "turn.settled",
        outcome: "completed",
        providerTurnOrdinal: 2,
        assistantText: "Independent next turn",
        tokenUsage: { inputTokens: 10, outputTokens: 5 },
      });
      expect(harness.endpoint.requestCount).toBe(sample.requests + 1);
    }).pipe(Effect.scoped, Effect.provide(piTestServices)),
  );

  it.live("releases a handled input without a model run and accepts the next turn", () =>
    Effect.gen(function* () {
      const harness = yield* makePiTestHarness({
        extensionSource: `
          export default function (pi) {
            pi.on("input", (event) => event.text === "Handle locally" ? { action: "handled" } : undefined);
          }
        `,
        replies: [{ chunks: [{ text: "New reply" }] }],
      });
      const session = yield* openPiThread(harness);
      yield* startTurn(session, "Handle locally");
      const first = yield* collectTurn(session.runtime).pipe(Effect.timeout("10 seconds"));
      expect(first.at(-1)).toMatchObject({ type: "turn.settled", outcome: "completed" });
      expect(harness.endpoint.requestCount).toBe(0);
      yield* startTurn(session, "Ask the model", 2);
      const next = yield* collectTurn(session.runtime).pipe(Effect.timeout("10 seconds"));
      expect(next.at(-1)).toMatchObject({ type: "turn.settled", outcome: "completed" });
      expect(harness.endpoint.requestCount).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(piTestServices)),
  );

  it.live(
    "settles only after the extension's last automatic inference and accounts for both requests",
    () =>
      Effect.gen(function* () {
        const harness = yield* makePiTestHarness({
          extensionSource: `
          export default function (pi) {
            let continued = false;
            pi.on("agent_before_settle", () => {
              if (continued) return;
              continued = true;
              return {
                entries: [{
                  type: "custom_message", customType: "finish-check",
                  content: "Check the draft once before finishing.", display: false,
                }],
                continue: true,
              };
            });
          }
        `,
          replies: [
            { chunks: [{ text: "Intermediate draft" }] },
            { chunks: [{ text: "Verified final answer" }] },
            { chunks: [{ text: "Independent next turn" }] },
          ],
        });
        const session = yield* openPiThread(harness);
        yield* startTurn(session, "Prepare a draft");
        const events = yield* collectTurn(session.runtime).pipe(Effect.timeout("15 seconds"));
        expect(
          events.findLast(
            (event) => event.type === "content.updated" && event.phase === "completed",
          ),
        ).toMatchObject({ text: "Verified final answer" });
        expect(events.at(-1)).toMatchObject({
          type: "turn.settled",
          outcome: "completed",
          tokenUsage: { inputTokens: 20, outputTokens: 10 },
        });
        expect(harness.endpoint.requestCount).toBe(2);
        yield* startTurn(session, "New question", 2);
        const next = yield* collectTurn(session.runtime).pipe(Effect.timeout("15 seconds"));
        expect(
          next.findLast((event) => event.type === "content.updated" && event.phase === "completed"),
        ).toMatchObject({ text: "Independent next turn" });
        expect(next.at(-1)).toMatchObject({ tokenUsage: { inputTokens: 10, outputTokens: 5 } });
        expect(harness.endpoint.requestCount).toBe(3);
      }).pipe(Effect.scoped, Effect.provide(piTestServices)),
  );

  it.live(
    "discovers custom models and streams the selected instance, model, and thinking level",
    () =>
      Effect.gen(function* () {
        const harness = yield* makePiTestHarness({
          replies: [{ chunks: [{ text: "Local " }, { text: "response" }] }],
        });
        yield* Effect.scoped(
          Effect.gen(function* () {
            const session = yield* openPiThread(harness);
            expect(session.thread.providerInstanceId).toBe(harness.instanceId);
            expect(session.runtime.providerSession.status).toBe("ready");
            expect(session.runtime.getModelContextWindow?.(session.modelSelection)).toBe(65_536);
            expect(harness.endpoint.requestCount).toBe(0);

            yield* startTurn(session, "Local question");
            const events = yield* collectTurn(session.runtime);
            expect(events.at(-1)).toMatchObject({ type: "turn.settled", outcome: "completed" });
            const message = events.findLast(
              (event) => event.type === "content.updated" && event.phase === "completed",
            );
            expect(message).toMatchObject({ text: "Local response", kind: "text" });
          }),
        );
        expect(harness.launches).toHaveLength(1);
        const launch = harness.launches[0]!;
        expect(launch.command).toMatchObject({
          options: {
            cwd: harness.cwd,
            extendEnv: false,
            env: {
              HOME: harness.home,
              PI_CODING_AGENT_DIR: harness.agentDir,
              PI_CODING_AGENT_SESSION_DIR: harness.sessionDir,
            },
          },
        });
        expect(() => process.kill(launch.pid, 0)).toThrow(/ESRCH/);
        expect(harness.endpoint.requests).toHaveLength(1);
        expect(harness.endpoint.requests[0]).toMatchObject({
          method: "POST",
          url: "/v1/chat/completions",
          headers: { authorization: `Bearer ${harness.apiKey}` },
          body: {
            model: "deliberate",
            reasoning_effort: "high",
            stream: true,
            messages: expect.arrayContaining([userMessage("Local question")]),
          },
        });
      }).pipe(Effect.scoped, Effect.provide(piTestServices)),
  );

  it.live("executes batched and nested tools and sends their results on subsequent requests", () =>
    Effect.gen(function* () {
      const harness = yield* makePiTestHarness({
        extensionSource: nestedReadExtension,
        replies: [
          {
            chunks: [
              {
                toolCalls: [
                  readFixture("call_note", "note.txt"),
                  readFixture("call_other", "other.txt"),
                ],
              },
            ],
          },
          {
            chunks: [
              {
                toolCalls: [{ id: "call_nested", name: "read_contract_fixture", arguments: {} }],
              },
            ],
          },
          { chunks: [{ text: "Read complete" }] },
        ],
      });
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.writeFileString(path.join(harness.cwd, "note.txt"), "fixture note");
      yield* fs.writeFileString(path.join(harness.cwd, "other.txt"), "another fixture");
      const session = yield* openPiThread(harness);
      yield* startTurn(session, "Read the two files, then reread the note");
      const events = yield* collectTurn(session.runtime);
      expect(events.at(-1)).toMatchObject({ type: "turn.settled", outcome: "completed" });
      const tools = events.filter(
        (event) => event.type === "tool.started" || event.type === "tool.completed",
      );
      for (const id of ["call_note", "call_other", "call_nested", "call_nested/1"]) {
        const pair = tools.filter((event) => event.toolCallId === id);
        expect(pair.map((event) => event.type)).toEqual(["tool.started", "tool.completed"]);
        expect(pair[1]).toMatchObject({
          toolCallId: id,
          isError: false,
          interrupted: false,
        });
      }
      const nested = tools.findLast((event) => event.toolCallId === "call_nested/1");
      expect(nested).toMatchObject({ toolName: "read", parentToolCallId: "call_nested" });
      expect(harness.endpoint.requestCount).toBe(3);
      expect(harness.endpoint.requests[0]?.body).toMatchObject({
        tools: expect.arrayContaining([
          expect.objectContaining({
            function: expect.objectContaining({ name: "read_contract_fixture" }),
          }),
        ]),
      });
      expect(harness.endpoint.requests[1]?.body).toMatchObject({
        messages: expect.arrayContaining([
          expect.objectContaining({
            role: "tool",
            tool_call_id: "call_note",
            content: "fixture note",
          }),
          expect.objectContaining({
            role: "tool",
            tool_call_id: "call_other",
            content: "another fixture",
          }),
        ]),
      });
      expect(harness.endpoint.requests[2]?.body).toMatchObject({
        messages: expect.arrayContaining([
          expect.objectContaining({
            role: "tool",
            tool_call_id: "call_nested",
            content: "fixture note",
          }),
        ]),
      });
    }).pipe(Effect.scoped, Effect.provide(piTestServices)),
  );

  it.live(
    "interrupts after a live text delta, cancels the model stream, and reuses the session",
    () =>
      Effect.gen(function* () {
        const harness = yield* makePiTestHarness({
          replies: [
            { chunks: [{ text: "Active stream" }, { text: "Too late", delayMs: 60_000 }] },
            { chunks: [{ text: "After stop" }] },
          ],
        });
        const session = yield* openPiThread(harness);
        yield* startTurn(session, "Start a stream");
        const events = yield* session.runtime.events.pipe(
          Stream.takeUntil(
            (event) =>
              event.type === "content.updated" && event.phase === "delta" && event.kind === "text",
          ),
          Stream.runCollect,
          Effect.timeout("10 seconds"),
        );
        const message = events.findLast(
          (event) => event.type === "content.updated" && event.phase === "delta",
        );
        expect(message).toMatchObject({ delta: "Active stream", kind: "text" });
        const active = events.findLast((event) => event.type === "turn.admitted");
        expect(active?.type).toBe("turn.admitted");
        yield* session.runtime.interruptTurn({
          providerThread: session.thread,
          providerTurnId: active!.providerTurnId,
        });
        const interrupted = yield* collectTurn(session.runtime);
        expect(interrupted.at(-1)).toMatchObject({
          type: "turn.settled",
          outcome: "interrupted",
        });
        expect(yield* Effect.promise(() => harness.endpoint.requests[0]!.disconnected)).toBe(true);
        yield* startTurn(session, "Continue after stop", 2);
        const recovered = yield* collectTurn(session.runtime);
        expect(recovered.at(-1)).toMatchObject({ type: "turn.settled", outcome: "completed" });
        expect(harness.endpoint.requestCount).toBe(2);
        expect(harness.launches).toHaveLength(1);
      }).pipe(Effect.scoped, Effect.provide(piTestServices)),
  );

  it.live("resumes the persisted session in a new Pi process and forks its native history", () =>
    Effect.gen(function* () {
      const harness = yield* makePiTestHarness({
        replies: [
          { chunks: [{ text: "Original answer" }] },
          { chunks: [{ text: "Resumed answer" }] },
          { chunks: [{ text: "Fork answer" }] },
        ],
      });
      const source = yield* Effect.scoped(
        Effect.gen(function* () {
          const original = yield* openPiThread(harness);
          yield* startTurn(original, "Original question");
          const events = yield* collectTurn(original.runtime);
          expect(events.at(-1)).toMatchObject({ type: "turn.settled", outcome: "completed" });
          const settled = events.findLast(
            (event) => event.type === "turn.settled" && event.origin === "native",
          )!;
          expect(settled.nativeSessionId).toBeDefined();
          expect(settled.nativeEntryId).toBeDefined();
          return {
            ...original.thread,
            nativeThreadRef: {
              driver: settled.driver,
              nativeId: settled.nativeSessionId!,
              strength: "strong" as const,
            },
            nativeConversationHeadRef: {
              driver: settled.driver,
              nativeId: settled.nativeEntryId!,
              strength: "strong" as const,
            },
          };
        }),
      );
      const sourceFile = nativeSessionFile(source);
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      expect(path.dirname(sourceFile)).toBe(harness.sessionDir);
      expect(yield* fs.exists(sourceFile)).toBe(true);
      const resumed = yield* openPiThread(harness, source);
      expect(harness.launches).toHaveLength(2);
      expect(resumed.thread.nativeThreadRef).toEqual(source.nativeThreadRef);
      yield* startTurn(resumed, "Resume question", 2);
      const resumedEvents = yield* collectTurn(resumed.runtime);
      expect(resumedEvents.at(-1)).toMatchObject({ type: "turn.settled", outcome: "completed" });
      expect(harness.endpoint.requests[1]?.body).toMatchObject({
        messages: expect.arrayContaining([
          userMessage("Original question"),
          { role: "assistant", content: "Original answer" },
          userMessage("Resume question"),
        ]),
      });
      const forked = yield* resumed.runtime.forkThread({
        sourceProviderThread: resumed.thread,
        targetThreadId: ThreadId.make("local-pi-fork"),
        targetProviderThreadId: ProviderThreadId.make("local-pi-fork-row"),
      });
      const forkFile = nativeSessionFile(forked);
      expect(forkFile).not.toBe(sourceFile);
      expect(path.dirname(forkFile)).toBe(harness.sessionDir);
      expect(forked.forkedFrom?.providerThreadId).toBe(resumed.thread.id);
      const fork = yield* openPiThread(harness, forked);
      yield* startTurn(fork, "Fork question");
      const forkEvents = yield* collectTurn(fork.runtime);
      expect(forkEvents.at(-1)).toMatchObject({ type: "turn.settled", outcome: "completed" });
      expect(harness.endpoint.requests[2]?.body).toMatchObject({
        messages: expect.arrayContaining([
          userMessage("Original question"),
          userMessage("Resume question"),
          userMessage("Fork question"),
        ]),
      });
      expect(yield* fs.readFileString(forkFile)).toContain("Fork question");
      expect(yield* fs.readFileString(sourceFile)).not.toContain("Fork question");
      expect(harness.endpoint.requestCount).toBe(3);
    }).pipe(Effect.scoped, Effect.provide(piTestServices)),
  );

  it.live("reports a model HTTP error as a failed turn", () =>
    Effect.gen(function* () {
      const harness = yield* makePiTestHarness({
        replies: [{ status: 400, message: "Rejected by local fixture" }],
      });
      const session = yield* openPiThread(harness);
      yield* startTurn(session, "Send a rejected prompt");
      const events = yield* collectTurn(session.runtime);
      expect(events.at(-1)).toMatchObject({
        type: "turn.settled",
        outcome: "failed",
        errorMessage: expect.stringContaining("Rejected by local fixture"),
      });
      expect(harness.endpoint.requestCount).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(piTestServices)),
  );

  it.live(
    "recovers from a retryable HTTP error with one settlement, usage, and release and isolates the next turn",
    () =>
      Effect.gen(function* () {
        const retryArrived = Promise.withResolvers<void>();
        const releaseRetry = Promise.withResolvers<void>();
        const harness = yield* makePiTestHarness({
          replies: [
            { status: 429, message: "Rate limit exceeded. Please try again." },
            {
              chunks: [{ text: "Recovered after retry" }],
              beforeReply: () => {
                retryArrived.resolve();
                return releaseRetry.promise;
              },
            },
            { chunks: [{ text: "Independent next turn" }] },
          ],
        });
        yield* Effect.addFinalizer(() => Effect.sync(() => releaseRetry.resolve()));
        const session = yield* openPiThread(harness);
        yield* startTurn(session, "Recover from a transient error");
        yield* Effect.promise(() => retryArrived.promise).pipe(Effect.timeout("20 seconds"));
        expect(harness.endpoint.requestCount).toBe(2);
        expect(session.runtime.providerSession.status).toBe("ready");
        expect(session.runtime.providerSession.lastError).toBeNull();
        // The retrying turn must keep ownership until the recovered response settles.
        const overlap = yield* Effect.flip(startTurn(session, "Overlapping turn", 2));
        expect(overlap._tag).toBe("ProviderAdapterTurnStartError");
        releaseRetry.resolve();

        const first = yield* collectTurn(session.runtime).pipe(Effect.timeout("20 seconds"));
        expect(first.filter((event) => event.type === "turn.settled")).toHaveLength(1);
        expect(
          first.some((event) => event.type === "session.status" && event.status === "error"),
        ).toBe(false);
        expect(
          first.filter((event) => event.type === "content.updated" && event.phase === "completed"),
        ).toMatchObject([{ text: "Recovered after retry", kind: "text" }]);
        expect(first.at(-1)).toMatchObject({
          type: "turn.settled",
          origin: "native",
          outcome: "completed",
          failure: null,
          providerTurnOrdinal: 1,
          assistantText: "Recovered after retry",
          tokenUsage: { inputTokens: 10, outputTokens: 5 },
        });
        expect(first.at(-1)).not.toHaveProperty("errorMessage");
        expect(session.runtime.providerSession.status).toBe("ready");
        expect(session.runtime.providerSession.lastError).toBeNull();
        expect(harness.endpoint.requestCount).toBe(2);
        expect(harness.launches).toHaveLength(1);

        yield* startTurn(session, "Follow-up question", 2);
        const next = yield* collectTurn(session.runtime).pipe(Effect.timeout("15 seconds"));
        expect(next.filter((event) => event.type === "turn.settled")).toHaveLength(1);
        expect(
          next.some((event) => event.type === "session.status" && event.status === "error"),
        ).toBe(false);
        expect(
          next.filter((event) => event.type === "content.updated" && event.phase === "completed"),
        ).toMatchObject([{ text: "Independent next turn", kind: "text" }]);
        expect(next.at(-1)).toMatchObject({
          type: "turn.settled",
          origin: "native",
          outcome: "completed",
          failure: null,
          providerTurnOrdinal: 2,
          assistantText: "Independent next turn",
          tokenUsage: { inputTokens: 10, outputTokens: 5 },
        });
        expect(next.at(-1)).not.toHaveProperty("errorMessage");
        expect(harness.endpoint.requestCount).toBe(3);
        expect(harness.launches).toHaveLength(1);
        expect(harness.endpoint.requests[2]?.body).toMatchObject({
          messages: expect.arrayContaining([
            userMessage("Recover from a transient error"),
            { role: "assistant", content: "Recovered after retry" },
            userMessage("Follow-up question"),
          ]),
        });
      }).pipe(Effect.scoped, Effect.provide(piTestServices)),
  );

  it.live(
    "settles a mid-stream model disconnect as failed and reuses the same session for the next turn",
    () =>
      Effect.gen(function* () {
        const harness = yield* makePiTestHarness({
          replies: [{ chunks: [{ text: "Partial stream before disconnect" }], disconnect: true }],
        });
        const session = yield* openPiThread(harness);
        yield* startTurn(session, "Stream until disconnect");
        const failed = yield* collectTurn(session.runtime).pipe(Effect.timeout("20 seconds"));
        expect(yield* Effect.promise(() => harness.endpoint.requests[0]!.disconnected)).toBe(true);
        expect(
          failed.some(
            (event) =>
              event.type === "content.updated" &&
              event.phase === "delta" &&
              event.kind === "text" &&
              event.text === "Partial stream before disconnect",
          ),
        ).toBe(true);
        expect(failed.filter((event) => event.type === "turn.settled")).toHaveLength(1);
        expect(failed.at(-1)).toMatchObject({
          type: "turn.settled",
          origin: "native",
          outcome: "failed",
          providerTurnOrdinal: 1,
          threadDisposition: "reusable",
        });
        expect(failed.at(-1)).not.toHaveProperty("tokenUsage");
        expect(session.runtime.providerSession.status).toBe("error");
        expect(session.runtime.providerSession.lastError).toEqual(expect.any(String));
        const failedRequestCount = harness.endpoint.requestCount;
        expect(failedRequestCount).toBeGreaterThanOrEqual(1);
        expect(harness.launches).toHaveLength(1);

        harness.endpoint.enqueue({ chunks: [{ text: "Recovered on next turn" }] });
        yield* startTurn(session, "Continue after disconnect", 2);
        const next = yield* collectTurn(session.runtime).pipe(Effect.timeout("15 seconds"));
        expect(next.filter((event) => event.type === "turn.settled")).toHaveLength(1);
        expect(
          next.filter((event) => event.type === "content.updated" && event.phase === "completed"),
        ).toMatchObject([{ text: "Recovered on next turn", kind: "text" }]);
        expect(next.at(-1)).toMatchObject({
          type: "turn.settled",
          origin: "native",
          outcome: "completed",
          failure: null,
          providerTurnOrdinal: 2,
          assistantText: "Recovered on next turn",
          tokenUsage: { inputTokens: 10, outputTokens: 5 },
        });
        expect(next.at(-1)).not.toHaveProperty("errorMessage");
        expect(session.runtime.providerSession.status).toBe("ready");
        expect(session.runtime.providerSession.lastError).toBeNull();
        expect(harness.endpoint.requestCount).toBe(failedRequestCount + 1);
        expect(harness.launches).toHaveLength(1);
        expect(harness.endpoint.requests[failedRequestCount]?.body).toMatchObject({
          messages: expect.arrayContaining([userMessage("Continue after disconnect")]),
        });
      }).pipe(Effect.scoped, Effect.provide(piTestServices)),
  );
});

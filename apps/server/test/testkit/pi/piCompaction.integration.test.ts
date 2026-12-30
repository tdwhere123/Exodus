// @effect-diagnostics nodeBuiltinImport:off - suite registration needs the artifact availability synchronously.
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as NodeFS from "node:fs";

import {
  collectTurn,
  nativeSessionFile,
  openPiThread,
  startTurn,
  userMessage,
} from "./piSession.testkit.ts";
import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

function compactionResult(
  events: Effect.Success<ReturnType<typeof collectTurn>>,
  reason: "manual" | "overflow" | "threshold",
) {
  const lifecycle = events.filter(
    (event) => event.type === "compaction.updated" || event.type === "turn.settled",
  );
  const [started, result] = lifecycle;
  const settled = lifecycle.at(-1);
  if (
    started?.type !== "compaction.updated" ||
    result?.type !== "compaction.updated" ||
    result.phase !== "completed" ||
    settled?.type !== "turn.settled"
  ) {
    throw new Error("Expected compaction before settlement");
  }
  expect(started).toMatchObject({ phase: "started", reason });
  expect(result).toMatchObject({ ordinal: started.ordinal, reason });
  // The bridge revises the same item if the continuation changes actual context usage.
  if (reason === "overflow") {
    const contextUsage = { usedTokens: 15 };
    expect(settled).toMatchObject({ origin: "native", contextUsage });
    expect(lifecycle.slice(2, -1)).toMatchObject([{ ...result, contextUsage }]);
  } else {
    expect(lifecycle).toHaveLength(3);
  }
  return result;
}

const writeCompactionSettings = Effect.fn("PiCompaction.writeSettings")(function* (
  agentDir: string,
  compaction: { readonly enabled: boolean; readonly keepRecentTokens: number },
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.writeFileString(
    path.join(agentDir, "settings.json"),
    JSON.stringify({ compaction, cacheWarming: "off" }),
  );
});

const verifyPlainTurn = Effect.fn("PiCompaction.verifyPlainTurn")(function* (
  session: Effect.Success<ReturnType<typeof openPiThread>>,
  ordinal: number,
  text: string,
  answer: string,
) {
  yield* startTurn(session, text, ordinal);
  const events = yield* collectTurn(session.runtime).pipe(Effect.timeout("15 seconds"));
  expect(events.some((event) => event.type === "compaction.updated")).toBe(false);
  expect(events.some((event) => event.type === "session.status" && event.status === "error")).toBe(
    false,
  );
  expect(
    events.filter((event) => event.type === "content.updated" && event.phase === "completed"),
  ).toMatchObject([{ text: answer, kind: "text" }]);
  expect(events.at(-1)).toMatchObject({
    type: "turn.settled",
    origin: "native",
    outcome: "completed",
    failure: null,
    providerTurnOrdinal: ordinal,
    assistantText: answer,
    tokenUsage: {
      usageScope: "main_agent",
      usageStatus: "complete",
      inputTokens: 10,
      outputTokens: 5,
    },
  });
  expect(events.at(-1)).not.toHaveProperty("errorMessage");
  expect(session.runtime.providerSession.status).toBe("ready");
  expect(session.runtime.providerSession.lastError).toBeNull();
});

// Keep Turn 2's assistant reply tiny ("OK") and Turn 2's user prompt well above keepRecentTokens: 32
// so Pi's cut point lands deterministically on Turn 2's user entry (non-split, 1 summary call).
const recentTurnPadding = "b".repeat(240);

describe("Pinned Pi RPC compaction lifecycle", () => {
  it.live(
    "recovers from context overflow via auto-compaction continuation with one settlement, usage, and release and isolates the next turn",
    () =>
      Effect.gen(function* () {
        const compactionArrived = Promise.withResolvers<void>();
        const releaseCompaction = Promise.withResolvers<void>();
        const continuationArrived = Promise.withResolvers<void>();
        const releaseContinuation = Promise.withResolvers<void>();
        const harness = yield* makePiTestHarness({
          replies: [
            { chunks: [{ text: "Stored alpha-1." }] },
            { chunks: [{ text: "OK" }] },
            { status: 400, message: "This model's maximum context length is 65536 tokens." },
            {
              chunks: [{ text: "Overflow summary retaining alpha-1." }],
              beforeReply: () => {
                compactionArrived.resolve();
                return releaseCompaction.promise;
              },
            },
            {
              chunks: [{ text: "Recovered after overflow compaction" }],
              beforeReply: () => {
                continuationArrived.resolve();
                return releaseContinuation.promise;
              },
            },
            { chunks: [{ text: "Independent turn after overflow" }] },
          ],
        });
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            releaseCompaction.resolve();
            releaseContinuation.resolve();
          }),
        );
        yield* writeCompactionSettings(harness.agentDir, { enabled: true, keepRecentTokens: 32 });
        const session = yield* openPiThread(harness);
        const fs = yield* FileSystem.FileSystem;

        yield* verifyPlainTurn(
          session,
          1,
          "Remember alpha-1 for earlier history.",
          "Stored alpha-1.",
        );
        yield* verifyPlainTurn(
          session,
          2,
          `Remember beta-2 for recent context: ${recentTurnPadding}`,
          "OK",
        );
        expect(harness.endpoint.requestCount).toBe(2);

        yield* startTurn(session, "Answer after overflow", 3);
        yield* Effect.promise(() => compactionArrived.promise).pipe(Effect.timeout("20 seconds"));
        expect(harness.endpoint.requestCount).toBe(4);
        expect(harness.endpoint.requests[3]?.rawBody).toContain(
          "Remember alpha-1 for earlier history.",
        );
        expect(session.runtime.providerSession.status).toBe("ready");
        expect(session.runtime.providerSession.lastError).toBeNull();
        // Turn 3 must keep ownership while overflow auto-compaction is running.
        const overlapCompacting = yield* Effect.flip(
          startTurn(session, "Overlapping during overflow compaction", 4),
        );
        expect(overlapCompacting._tag).toBe("ProviderAdapterTurnStartError");
        releaseCompaction.resolve();

        yield* Effect.promise(() => continuationArrived.promise).pipe(Effect.timeout("20 seconds"));
        expect(harness.endpoint.requestCount).toBe(5);
        expect(harness.endpoint.requests[4]?.rawBody).toContain(
          "Overflow summary retaining alpha-1.",
        );
        expect(harness.endpoint.requests[4]?.rawBody).toContain("Answer after overflow");
        expect(harness.endpoint.requests[4]?.rawBody).not.toContain(
          "Remember alpha-1 for earlier history.",
        );
        expect(session.runtime.providerSession.status).toBe("ready");
        expect(session.runtime.providerSession.lastError).toBeNull();
        // Turn 3 must still keep ownership during the automatic post-compaction continuation.
        const overlapContinuing = yield* Effect.flip(
          startTurn(session, "Overlapping during overflow continuation", 4),
        );
        expect(overlapContinuing._tag).toBe("ProviderAdapterTurnStartError");
        releaseContinuation.resolve();

        const turn3 = yield* collectTurn(session.runtime).pipe(Effect.timeout("20 seconds"));
        expect(
          turn3.some((event) => event.type === "session.status" && event.status === "error"),
        ).toBe(false);
        const compactionCompleted = compactionResult(turn3, "overflow");
        expect(compactionCompleted).toMatchObject({
          reason: "overflow",
          aborted: false,
          willRetry: true,
          summary: expect.stringContaining("Overflow summary retaining alpha-1."),
          tokensBefore: expect.any(Number),
          firstKeptEntryId: expect.any(String),
        });
        expect(
          turn3.filter((event) => event.type === "content.updated" && event.phase === "completed"),
        ).toMatchObject([{ text: "Recovered after overflow compaction", kind: "text" }]);
        expect(turn3.at(-1)).toMatchObject({
          type: "turn.settled",
          origin: "native",
          outcome: "completed",
          failure: null,
          providerTurnOrdinal: 3,
          assistantText: "Recovered after overflow compaction",
          // The rejected 400 attempt had unknown usage, so combined summary + continuation is partial.
          tokenUsage: {
            usageScope: "main_agent",
            usageStatus: "partial",
            inputTokens: 20,
            outputTokens: 10,
          },
        });
        expect(turn3.at(-1)).not.toHaveProperty("errorMessage");
        expect(session.runtime.providerSession.status).toBe("ready");
        expect(session.runtime.providerSession.lastError).toBeNull();
        expect(harness.endpoint.requestCount).toBe(5);
        expect(harness.launches).toHaveLength(1);

        const sessionJsonl = yield* fs.readFileString(nativeSessionFile(session.thread));
        expect(sessionJsonl).toContain('"type":"compaction"');
        expect(sessionJsonl).toContain("Overflow summary retaining alpha-1.");

        yield* verifyPlainTurn(
          session,
          4,
          "Independent follow-up after overflow",
          "Independent turn after overflow",
        );
        expect(harness.endpoint.requestCount).toBe(6);
        expect(harness.launches).toHaveLength(1);
        expect(harness.endpoint.requests[5]?.rawBody).toContain(
          "Overflow summary retaining alpha-1.",
        );
        expect(harness.endpoint.requests[5]?.rawBody).not.toContain(
          "Remember alpha-1 for earlier history.",
        );
        expect(harness.endpoint.requests[5]?.body).toMatchObject({
          messages: expect.arrayContaining([
            userMessage("Answer after overflow"),
            { role: "assistant", content: "Recovered after overflow compaction" },
            userMessage("Independent follow-up after overflow"),
          ]),
        });
      }).pipe(Effect.scoped, Effect.provide(piTestServices)),
  );

  it.live(
    "completes threshold auto-compaction before settling with combined usage and reduced context and isolates the next turn",
    () =>
      Effect.gen(function* () {
        const compactionArrived = Promise.withResolvers<void>();
        const releaseCompaction = Promise.withResolvers<void>();
        const harness = yield* makePiTestHarness({
          replies: [
            { chunks: [{ text: "Stored gamma-1." }] },
            // Exceeds deliberate's 65_536 - 16_384 = 49_152 default auto-compaction threshold.
            { chunks: [{ text: "OK" }], promptTokens: 50_000 },
            {
              chunks: [{ text: "Threshold summary retaining gamma-1." }],
              beforeReply: () => {
                compactionArrived.resolve();
                return releaseCompaction.promise;
              },
            },
            { chunks: [{ text: "Independent turn after threshold" }] },
          ],
        });
        yield* Effect.addFinalizer(() => Effect.sync(() => releaseCompaction.resolve()));
        yield* writeCompactionSettings(harness.agentDir, { enabled: true, keepRecentTokens: 32 });
        const session = yield* openPiThread(harness);
        const fs = yield* FileSystem.FileSystem;

        yield* verifyPlainTurn(
          session,
          1,
          "Remember gamma-1 for earlier history.",
          "Stored gamma-1.",
        );
        expect(harness.endpoint.requestCount).toBe(1);

        yield* startTurn(session, `Remember delta-2 for recent context: ${recentTurnPadding}`, 2);
        yield* Effect.promise(() => compactionArrived.promise).pipe(Effect.timeout("20 seconds"));
        expect(harness.endpoint.requestCount).toBe(3);
        expect(harness.endpoint.requests[2]?.rawBody).toContain(
          "Remember gamma-1 for earlier history.",
        );
        expect(session.runtime.providerSession.status).toBe("ready");
        expect(session.runtime.providerSession.lastError).toBeNull();
        // Turn 2 must keep ownership until threshold auto-compaction finishes and agent_settled arrives.
        const overlap = yield* Effect.flip(
          startTurn(session, "Overlapping during threshold compaction", 3),
        );
        expect(overlap._tag).toBe("ProviderAdapterTurnStartError");
        releaseCompaction.resolve();

        const turn2 = yield* collectTurn(session.runtime).pipe(Effect.timeout("20 seconds"));
        expect(
          turn2.some((event) => event.type === "session.status" && event.status === "error"),
        ).toBe(false);
        const compactionCompleted = compactionResult(turn2, "threshold");
        expect(compactionCompleted).toMatchObject({
          reason: "threshold",
          aborted: false,
          willRetry: false,
          summary: expect.stringContaining("Threshold summary retaining gamma-1."),
          tokensBefore: expect.any(Number),
          tokensAfter: expect.any(Number),
          firstKeptEntryId: expect.any(String),
        });
        if (
          compactionCompleted.tokensBefore === undefined ||
          compactionCompleted.tokensAfter === undefined
        ) {
          throw new Error("Expected completed threshold compaction token counts");
        }
        expect(compactionCompleted.tokensBefore).toBeGreaterThanOrEqual(50_000);
        expect(compactionCompleted.tokensAfter).toBeLessThan(compactionCompleted.tokensBefore);
        expect(
          turn2.filter((event) => event.type === "content.updated" && event.phase === "completed"),
        ).toMatchObject([{ text: "OK", kind: "text" }]);
        const settled2 = turn2.at(-1);
        expect(settled2).toMatchObject({
          type: "turn.settled",
          origin: "native",
          outcome: "completed",
          failure: null,
          providerTurnOrdinal: 2,
          assistantText: "OK",
          tokenUsage: {
            usageScope: "main_agent",
            usageStatus: "complete",
            inputTokens: 50_010,
            outputTokens: 10,
          },
          contextUsage: {
            usedTokens: compactionCompleted.tokensAfter,
            maxTokens: 65_536,
          },
        });
        expect(settled2).not.toHaveProperty("errorMessage");
        expect(session.runtime.providerSession.status).toBe("ready");
        expect(session.runtime.providerSession.lastError).toBeNull();
        expect(harness.endpoint.requestCount).toBe(3);
        expect(harness.launches).toHaveLength(1);

        const sessionJsonl = yield* fs.readFileString(nativeSessionFile(session.thread));
        expect(sessionJsonl).toContain('"type":"compaction"');
        expect(sessionJsonl).toContain("Threshold summary retaining gamma-1.");

        yield* verifyPlainTurn(
          session,
          3,
          "Follow up after threshold compaction",
          "Independent turn after threshold",
        );
        expect(harness.endpoint.requestCount).toBe(4);
        expect(harness.launches).toHaveLength(1);
        expect(harness.endpoint.requests[3]?.rawBody).toContain(
          "Threshold summary retaining gamma-1.",
        );
        expect(harness.endpoint.requests[3]?.rawBody).toContain(
          "Follow up after threshold compaction",
        );
        expect(harness.endpoint.requests[3]?.rawBody).not.toContain(
          "Remember gamma-1 for earlier history.",
        );
      }).pipe(Effect.scoped, Effect.provide(piTestServices)),
  );

  it.live(
    "settles manual /compact once with summary usage and context estimate and runs an independent next turn",
    () =>
      Effect.gen(function* () {
        const compactionArrived = Promise.withResolvers<void>();
        const releaseCompaction = Promise.withResolvers<void>();
        const harness = yield* makePiTestHarness({
          replies: [
            { chunks: [{ text: "Stored epsilon-1." }] },
            { chunks: [{ text: "OK" }] },
            {
              chunks: [{ text: "Manual summary preserving epsilon-1." }],
              beforeReply: () => {
                compactionArrived.resolve();
                return releaseCompaction.promise;
              },
            },
            { chunks: [{ text: "Recalled epsilon-1 after manual compaction" }] },
          ],
        });
        yield* Effect.addFinalizer(() => Effect.sync(() => releaseCompaction.resolve()));
        yield* writeCompactionSettings(harness.agentDir, { enabled: false, keepRecentTokens: 32 });
        const session = yield* openPiThread(harness);
        const fs = yield* FileSystem.FileSystem;

        yield* verifyPlainTurn(
          session,
          1,
          "Remember epsilon-1 for manual compaction.",
          "Stored epsilon-1.",
        );
        yield* verifyPlainTurn(
          session,
          2,
          `Remember zeta-2 for manual compaction: ${recentTurnPadding}`,
          "OK",
        );
        expect(harness.endpoint.requestCount).toBe(2);

        yield* startTurn(session, "/compact preserve epsilon-1", 3);
        yield* Effect.promise(() => compactionArrived.promise).pipe(Effect.timeout("20 seconds"));
        expect(harness.endpoint.requestCount).toBe(3);
        expect(harness.endpoint.requests[2]?.rawBody).toContain("preserve epsilon-1");
        expect(harness.endpoint.requests[2]?.rawBody).toContain(
          "Remember epsilon-1 for manual compaction.",
        );
        expect(session.runtime.providerSession.status).toBe("ready");
        expect(session.runtime.providerSession.lastError).toBeNull();
        // Manual compaction owns the session until compact responds and settles.
        const overlap = yield* Effect.flip(
          startTurn(session, "Overlapping during manual compaction", 4),
        );
        expect(overlap._tag).toBe("ProviderAdapterTurnStartError");
        releaseCompaction.resolve();

        const turn3 = yield* collectTurn(session.runtime).pipe(Effect.timeout("20 seconds"));
        expect(turn3.some((event) => event.type === "content.updated")).toBe(false);
        expect(
          turn3.some((event) => event.type === "session.status" && event.status === "error"),
        ).toBe(false);
        const compactionCompleted = compactionResult(turn3, "manual");
        expect(compactionCompleted).toMatchObject({
          reason: "manual",
          aborted: false,
          willRetry: false,
          summary: expect.stringContaining("Manual summary preserving epsilon-1."),
          tokensBefore: expect.any(Number),
          tokensAfter: expect.any(Number),
          firstKeptEntryId: expect.any(String),
        });
        const settled3 = turn3.at(-1);
        expect(settled3).toMatchObject({
          type: "turn.settled",
          origin: "native",
          outcome: "completed",
          failure: null,
          providerTurnOrdinal: 3,
          tokenUsage: {
            usageScope: "main_agent",
            usageStatus: "complete",
            inputTokens: 10,
            outputTokens: 5,
          },
          contextUsage: {
            usedTokens: compactionCompleted.tokensAfter,
            maxTokens: 65_536,
          },
        });
        expect(settled3).not.toHaveProperty("assistantText");
        expect(settled3).not.toHaveProperty("errorMessage");
        expect(session.runtime.providerSession.status).toBe("ready");
        expect(session.runtime.providerSession.lastError).toBeNull();
        expect(harness.endpoint.requestCount).toBe(3);
        expect(harness.launches).toHaveLength(1);

        const sessionJsonl = yield* fs.readFileString(nativeSessionFile(session.thread));
        expect(sessionJsonl).toContain('"type":"compaction"');
        expect(sessionJsonl).toContain("Manual summary preserving epsilon-1.");

        yield* verifyPlainTurn(
          session,
          4,
          "Recall epsilon-1 after manual compaction",
          "Recalled epsilon-1 after manual compaction",
        );
        expect(harness.endpoint.requestCount).toBe(4);
        expect(harness.launches).toHaveLength(1);
        expect(harness.endpoint.requests[3]?.rawBody).toContain(
          "Manual summary preserving epsilon-1.",
        );
        expect(harness.endpoint.requests[3]?.rawBody).not.toContain(
          "Remember epsilon-1 for manual compaction.",
        );
        expect(harness.endpoint.requests[3]?.rawBody).not.toContain("/compact");
        expect(harness.endpoint.requests[3]?.body).toMatchObject({
          messages: expect.arrayContaining([
            userMessage("Recall epsilon-1 after manual compaction"),
          ]),
        });
      }).pipe(Effect.scoped, Effect.provide(piTestServices)),
  );

  it.live(
    "settles a refused manual /compact once without usage and reuses the same session for the next turn",
    () =>
      Effect.gen(function* () {
        const harness = yield* makePiTestHarness({
          replies: [
            { chunks: [{ text: "Stored eta-1." }] },
            { chunks: [{ text: "Continued after refused compaction" }] },
          ],
        });
        yield* writeCompactionSettings(harness.agentDir, {
          enabled: false,
          keepRecentTokens: 20_000,
        });
        const session = yield* openPiThread(harness);

        yield* verifyPlainTurn(session, 1, "Remember eta-1", "Stored eta-1.");
        expect(harness.endpoint.requestCount).toBe(1);

        yield* startTurn(session, "/compact", 2);
        const turn2 = yield* collectTurn(session.runtime).pipe(Effect.timeout("15 seconds"));
        expect(turn2.some((event) => event.type === "content.updated")).toBe(false);
        const compactionCompleted = compactionResult(turn2, "manual");
        expect(compactionCompleted).toMatchObject({
          reason: "manual",
          aborted: false,
          willRetry: false,
          errorMessage: expect.any(String),
        });
        expect(compactionCompleted).not.toHaveProperty("summary");
        expect(compactionCompleted).not.toHaveProperty("tokensBefore");
        expect(compactionCompleted).not.toHaveProperty("tokensAfter");
        expect(turn2.at(-1)).toMatchObject({
          type: "turn.settled",
          origin: "native",
          outcome: "failed",
          providerTurnOrdinal: 2,
          threadDisposition: "reusable",
          errorMessage: expect.any(String),
        });
        expect(turn2.at(-1)).not.toHaveProperty("tokenUsage");
        expect(turn2.at(-1)).not.toHaveProperty("assistantText");
        expect(session.runtime.providerSession.status).toBe("error");
        expect(session.runtime.providerSession.lastError).toEqual(expect.any(String));
        expect(harness.endpoint.requestCount).toBe(1);
        expect(harness.launches).toHaveLength(1);

        yield* verifyPlainTurn(
          session,
          3,
          "Continue after refused compaction",
          "Continued after refused compaction",
        );
        expect(harness.endpoint.requestCount).toBe(2);
        expect(harness.launches).toHaveLength(1);
        expect(harness.endpoint.requests[1]?.rawBody).not.toContain("/compact");
        expect(harness.endpoint.requests[1]?.body).toMatchObject({
          messages: expect.arrayContaining([
            userMessage("Remember eta-1"),
            { role: "assistant", content: "Stored eta-1." },
            userMessage("Continue after refused compaction"),
          ]),
        });
      }).pipe(Effect.scoped, Effect.provide(piTestServices)),
  );
});

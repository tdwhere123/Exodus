// @effect-diagnostics nodeBuiltinImport:off -- Exercise the exact isolated preload source.
import * as NodeCrypto from "node:crypto";
import * as NodeVM from "node:vm";
import { describe, expect, it } from "@effect/vitest";
import { BindingId, RunId } from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { readPiContextUsage } from "../../../src/server/execution/compaction.ts";
import { PI_CONTEXT_PAYLOAD_SOURCE } from "../../../src/server/execution/contextPayloadSource.ts";

function measure(
  body: unknown,
  source: ReadonlyArray<unknown> = [],
  normalized: ReadonlyArray<unknown> = [],
) {
  const inspect: (
    raw: string,
    source: ReadonlyArray<unknown>,
    normalized: ReadonlyArray<unknown>,
  ) => unknown = NodeVM.runInNewContext(
    PI_CONTEXT_PAYLOAD_SOURCE +
      "\n(raw, source, normalized) => {nativeSummaries.clear(); source.forEach(rememberSummary); const o = {summaries:new Set(), fileReads:new Set()}; normalized.forEach(m => noteInputSource(m, o)); return measureProviderPayload(raw, o.summaries, undefined, o.fileReads);}",
    { createHash: NodeCrypto.createHash },
  );
  return inspect(JSON.stringify(body), source, normalized);
}

describe("bounded provider request attribution", () => {
  it("distinguishes typed summaries, explicit document text, tools and messages without inventing binary tokens", () => {
    const text = "Native summary:\n<summary>\n12345678\n</summary>";
    const fake = "<summary>pasted</summary>";
    const body = {
      system: [{ type: "text", text: "12345678" }],
      tools: [{ name: "read" }],
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text },
            { type: "text", text: fake },
            { type: "document", source: { type: "text", data: "12345678" } },
            { type: "image", source: { type: "base64", data: "x".repeat(1000) } },
            { type: "tool_result", content: [{ type: "text", text: "12345678" }] },
          ],
        },
      ],
    };
    expect(
      measure(
        body,
        [{ role: "compactionSummary", timestamp: 4, summary: "12345678" }],
        [{ role: "user", timestamp: 4, content: [{ type: "text", text }] }],
      ),
    ).toEqual({
      system: 2,
      toolDefinitions: Math.ceil(JSON.stringify(body.tools).length / 4),
      summary: Math.ceil(text.length / 4),
      messages: Math.ceil(fake.length / 4),
      files: 2,
      toolResults: 2,
    });
    expect(measure(body)).not.toHaveProperty("summary");
  });
  it("assigns only a correlated successful file-read result, not a path mentioned by the user", () => {
    const body = {
      messages: [
        { role: "user", content: "/tmp" },
        { role: "tool", tool_call_id: "read-1", content: "file content" },
        { role: "tool", tool_call_id: "read-2", content: "failure!" },
      ],
    };
    const read = { role: "toolResult", toolName: "read", toolCallId: "read-1", isError: false };
    expect(measure(body, [], [read, { ...read, toolCallId: "read-2", isError: true }])).toEqual({
      messages: 1,
      files: 3,
      toolResults: 2,
    });
  });
  it("declines partial continuations and oversized captures instead of stretching estimates to the bill", () => {
    expect(measure({ input: [], previous_response_id: "other" })).toBeUndefined();
    expect(
      measure({ messages: [{ role: "user", content: "x".repeat(2 * 1024 * 1024) }] }),
    ).toBeUndefined();
    expect(measure({ messages: [{ role: "other", content: "abcd" }] })).toEqual({ unknown: 1 });
  });
});

it.effect(
  "accepts last-request evidence only for this settled run, binding, model, leaf and time",
  () =>
    Effect.gen(function* () {
      const identity = {
        runId: RunId.make("run"),
        bindingId: BindingId.make("binding"),
        bindingGeneration: 3,
      };
      const match = { identity, model: "fixture/model", leaf: "assistant" };
      const snapshot = {
        basis: "provider_payload",
        model: match.model,
        estimatedTokens: { system: 11 },
        reportedInputTokens: 15,
        cachedInputTokens: 7,
      };
      const record = { ...identity, startedAtMs: 1000, leafId: match.leaf, snapshot };
      const read = (candidate: unknown, live: number | null = 200, leaf = match.leaf) =>
        readPiContextUsage(
          (command) =>
            Effect.succeed(
              command.type === "get_session_stats"
                ? { contextUsage: { tokens: live, contextWindow: 1000 } }
                : {
                    exodusSessionLeafId: leaf,
                    exodusLastRequest: candidate,
                    exodusCompactionReserveTokens: 80,
                  },
            ),
          25,
          DateTime.makeUnsafe(1000),
          true,
          match,
        );
      expect(yield* read(record)).toMatchObject({
        usedTokens: 200,
        maxTokens: 1000,
        autoCompactThreshold: 920,
        lastRequest: snapshot,
      });
      for (const candidate of [
        undefined,
        { ...record, runId: "previous" },
        { ...record, bindingId: "previous" },
        { ...record, bindingGeneration: 2 },
        { ...record, leafId: "other" },
        { ...record, startedAtMs: 999 },
        { ...record, snapshot: { ...snapshot, model: "other" } },
        { ...record, snapshot: { ...snapshot, cachedInputTokens: 30 } },
      ]) {
        expect(yield* read(candidate)).not.toHaveProperty("lastRequest");
      }
      expect(yield* read(record, 200, "compaction")).not.toHaveProperty("lastRequest");
      expect(yield* read(record, null)).toEqual({ usedTokens: 25, maxTokens: 1000 });
    }),
);

it("keeps only a successful matching HTTP input and the exact accepted Pi result object", async () => {
  const probe: () => Promise<readonly unknown[]> = NodeVM.runInNewContext(
    PI_CONTEXT_PAYLOAD_SOURCE +
      `
    async () => {
      const prepared={model:{api:"openai-completions",provider:"fixture",id:"model"}, options:{sessionId:"s"}};
      const o = beginObservation(prepared);
      const send = (n, raw, ok) => captureHttpInput(o,n,JSON.stringify(raw),{ok});
      const payload={model:"model", messages:[{role:"user",content:"12345678"}]};
      o.sequence=2;
      send(1,payload,true);
      const stale = o.estimatedTokens;
      send(2,{...payload,model:"wrong"},true);
      const switched = o.estimatedTokens;
      send(2,payload,false);
      const failed = o.estimatedTokens;
      send(2,payload,true);
      const answer={role:"assistant",provider:"fixture",model:"model",stopReason:"stop",usage:{input:11,cacheRead:7,cacheWrite:3}};
      associateResult(o,{result:()=>Promise.resolve(answer)});
      await Promise.resolve();
      const inspect = message => observedRequestFor({sessionId:"s", model:prepared.model,sessionManager:{getLeafEntry:()=>({type:"message",id:"leaf",message})}});
      const accepted = inspect(answer)?.snapshot;
      const cloned = inspect({...answer});
      beginObservation(prepared);
      return [stale,switched,failed,accepted,cloned,inspect(answer)];
    }`,
    {
      createHash: NodeCrypto.createHash,
      context: { runId: "r", bindingId: "b", bindingGeneration: 1 },
    },
  );
  const expected = {
    basis: "provider_payload",
    model: "fixture/model",
    estimatedTokens: { messages: 2 },
    reportedInputTokens: 21,
    cachedInputTokens: 7,
  };
  expect(await probe()).toEqual([undefined, undefined, undefined, expected, undefined, undefined]);
});

// @effect-diagnostics nodeBuiltinImport:off -- observe the actual Node worker and its exit.
import * as NodeWorkerThreads from "node:worker_threads";
import { expect, it } from "@effect/vitest";
import { DOCUMENT_PACKAGE_BYTES } from "@exodus/observation-core/documentPackage";
import { DOCUMENT_PROGRAM_LIMITS } from "@exodus/observation-core/documentProgram";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";
import { runDocumentWorker } from "../../../src/platform/process/documentWorker.ts";

const sample = {
  manifest: {
    apiVersion: 1,
    id: "local.uppercase",
    version: "1.0.0",
    provides: { name: "document.extract", major: 1 },
    input: "document",
  },
  title: "Uppercase selection",
  permissions: ["selection"],
  program: { apiVersion: 1, steps: [{ op: "uppercase" }] },
  tests: [
    { input: "a", expected: "A" },
    { input: "你好b", expected: "你好B" },
  ],
};
const json = JSON.stringify(sample);

it.live(
  "trials see only package examples and a separate run receives only the given selection",
  () =>
    Effect.gen(function* () {
      const job = { operation: "trial", json, text: "must stay in the host" } as const;
      const post = vi.spyOn(NodeWorkerThreads.Worker.prototype, "postMessage");
      try {
        const trial = yield* runDocumentWorker(job);
        expect(post).toHaveBeenCalledExactlyOnceWith({ operation: "trial", json }, []);
        expect(trial).toMatchObject({
          _tag: "trial",
          passed: true,
          usage: { steps: 2, inputBytes: 8, outputBytes: 8, workUnits: 16 },
        });
        expect(trial).not.toHaveProperty("text");
        expect(yield* runDocumentWorker({ operation: "run", json, text: "doc" })).toEqual({
          _tag: "run",
          text: "DOC",
          usage: { steps: 1, inputBytes: 3, outputBytes: 3, workUnits: 6 },
        });
        expect(post.mock.contexts).toMatchObject([{ threadId: -1 }, { threadId: -1 }]);
      } finally {
        post.mockRestore();
      }
    }),
);

it.live(
  "rejects oversize transfers and fails one over-budget program without tainting another",
  () =>
    Effect.gen(function* () {
      const run = (source: string, text: string) =>
        runDocumentWorker({ operation: "run", json: source, text });
      const oversized = "x".repeat(DOCUMENT_PACKAGE_BYTES + 1);
      expect((yield* Effect.flip(run(oversized, ""))).reason).toBe("package_limit");
      const text = "a".repeat(DOCUMENT_PROGRAM_LIMITS.inputBytes);
      expect((yield* Effect.flip(run(json, text + "a"))).reason).toBe("input_limit");
      expect((yield* Effect.flip(run("{}", "a"))).reason).toBe("invalid_package");
      const program = { apiVersion: 1, steps: [{ op: "replace", find: "a", with: "aa" }] };
      expect((yield* Effect.flip(run(JSON.stringify({ ...sample, program }), text))).reason).toBe(
        "output_limit",
      );
      expect(yield* run(json, "x")).toMatchObject({ _tag: "run", text: "X" });
    }),
);

it.effect.each(["interrupt", "timeout", "unexpected exit"] as const)(
  "drains the real worker before returning from %s",
  (stop) =>
    Effect.gen(function* () {
      // Hold only the first request at the transport boundary. No sleep or custom worker script.
      const started = Promise.withResolvers<NodeWorkerThreads.Worker>();
      const post = vi
        .spyOn(NodeWorkerThreads.Worker.prototype, "postMessage")
        .mockImplementationOnce(function (this: NodeWorkerThreads.Worker) {
          started.resolve(this);
        });
      try {
        const fiber = yield* runDocumentWorker({ operation: "trial", json }).pipe(
          Effect.flip,
          Effect.forkScoped,
        );
        const worker = yield* Effect.promise(() => started.promise);
        expect(worker.threadId).toBeGreaterThan(0);
        if (stop === "interrupt") {
          yield* Fiber.interrupt(fiber);
          const exit = yield* Fiber.await(fiber);
          expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
        } else {
          if (stop === "timeout") yield* TestClock.adjust("6 seconds");
          else yield* Effect.promise(() => worker.terminate());
          expect((yield* Fiber.join(fiber)).reason).toBe(
            stop === "timeout" ? "timeout" : "worker_failed",
          );
        }
        expect(worker.threadId).toBe(-1);
      } finally {
        post.mockRestore();
      }
    }),
);

it.live("runs only a fresh string transform in the worker, drains failures and recovers", () =>
  Effect.gen(function* () {
    const script = (javascript: string) =>
      JSON.stringify({ ...sample, program: { apiVersion: 1, javascript } });
    const upper = script(
      "s => { if (globalThis.seen || typeof process !== 'undefined' || typeof fetch !== 'undefined') throw Error(); globalThis.seen=true; return s.toUpperCase() }",
    );
    const post = vi.spyOn(NodeWorkerThreads.Worker.prototype, "postMessage");
    try {
      expect(yield* runDocumentWorker({ operation: "trial", json: upper })).toMatchObject({
        _tag: "trial",
        passed: true,
        usage: { steps: 2 },
      });
      for (const [source, reason] of [
        ["s => {for(;;){}}", "work_limit"],
        ["s => {throw Error(s)}", "invalid_program"],
        ["s => 'x'.repeat(8 * 1024 * 1024)", "invalid_program"],
        ["s => 'x'.repeat(100000)", "output_limit"],
      ] as const) {
        const failed = yield* Effect.flip(
          runDocumentWorker({ operation: "run", json: script(source), text: "private-fixture" }),
        );
        expect(failed.reason).toBe(reason);
        expect(failed.message).not.toContain("private-fixture");
      }
      expect(
        yield* runDocumentWorker({ operation: "run", json: upper, text: "after" }),
      ).toMatchObject({ _tag: "run", text: "AFTER" });
      expect(post.mock.contexts).toEqual(
        Array.from({ length: 6 }, () => expect.objectContaining({ threadId: -1 })),
      );
    } finally {
      post.mockRestore();
    }
  }),
);

import { describe, expect, it } from "vite-plus/test";
import type {
  ExecutionProviderTurn,
  ExecutionRun,
  ExecutionRunAttempt,
  ExecutionThreadProjection,
} from "@exodus/contracts/execution";
import type { RunAttemptId, RunId } from "@exodus/contracts/protocol/identity";

import {
  manualContinuationReplaySource,
  unsentManualContinuationSource,
} from "../../src/execution/executionManualContinuation.ts";
import { isRetryableProviderFailure } from "../../src/execution/executionThreadError.ts";

// The source only reads id/manualContinuationOfRunId on runs, runId+id
// on attempts, and runAttemptId on turns, so the fixtures carry just those fields.
const run = (id: string, manualContinuationOfRunId?: string) =>
  ({ id, manualContinuationOfRunId }) as unknown as ExecutionRun;

const attempt = (id: string, runId: string) => ({ id, runId }) as unknown as ExecutionRunAttempt;

const turn = (runAttemptId: string | null) =>
  ({ runAttemptId: runAttemptId as RunAttemptId | null }) as ExecutionProviderTurn;

const projection = (
  runs: ExecutionRun[],
  attempts: ExecutionRunAttempt[],
  providerTurns: ExecutionProviderTurn[],
) =>
  ({ runs, attempts, providerTurns }) as Pick<
    ExecutionThreadProjection,
    "runs" | "attempts" | "providerTurns"
  >;

describe("unsentManualContinuationSource", () => {
  it("returns undefined when the source run no longer exists", () => {
    expect(
      unsentManualContinuationSource(run("r2", "ghost" as RunId), projection([run("r2")], [], [])),
    ).toBeUndefined();
  });

  it("returns the source run when it never had an accepted attempt", () => {
    const source = run("src");
    expect(
      unsentManualContinuationSource(run("r2", "src" as RunId), projection([source], [], [])),
    ).toBe(source);
  });

  it("returns undefined once the source attempt was accepted", () => {
    const a1 = attempt("a1", "src");
    expect(
      unsentManualContinuationSource(
        run("r2", "src" as RunId),
        projection([run("src")], [a1], [turn("a1")]),
      ),
    ).toBeUndefined();
  });

  it("walks a chain of manual continuations until a source that never delivered", () => {
    const root = run("root");
    const mid = run("mid", "root" as RunId);
    expect(
      unsentManualContinuationSource(run("r3", "mid" as RunId), projection([root, mid], [], [])),
    ).toBe(root);
  });

  it("stops the chain at a source whose attempt was accepted", () => {
    const root = run("root");
    const mid = run("mid", "root" as RunId);
    const midAccepted = attempt("a-mid", "mid");
    const rootAttempt = attempt("a-root", "root");
    expect(
      unsentManualContinuationSource(
        run("r3", "mid" as RunId),
        projection([root, mid], [midAccepted, rootAttempt], [turn("a-mid")]),
      ),
    ).toBeUndefined();
  });

  it("stops on a cyclic continuation chain instead of looping", () => {
    const a = run("a", "b" as RunId);
    const b = run("b", "a" as RunId);
    expect(
      unsentManualContinuationSource(run("c", "a" as RunId), projection([a, b], [], [])),
    ).toBeUndefined();
  });

  it("treats a turn with promptDropped as unsent", () => {
    const source = run("src");
    const a1 = attempt("a1", "src");
    const dropped = { ...turn("a1"), promptDropped: true as const };
    expect(
      unsentManualContinuationSource(
        run("r2", "src" as RunId),
        projection([source], [a1], [dropped]),
      ),
    ).toBe(source);
  });
});

describe("manualContinuationReplaySource", () => {
  it("replays the root user-message run for a failed source run whose provider turn was delivered", () => {
    const failedRoot = { ...run("r1"), status: "failed" as const };
    const a1 = attempt("a1", "r1");
    expect(
      manualContinuationReplaySource(
        run("r2", "r1" as RunId),
        projection([failedRoot], [a1], [turn("a1")]),
      ),
    ).toBe(failedRoot);
  });

  it("walks chained failed retries back to the root run that owns the original user message", () => {
    const root = { ...run("r1"), status: "failed" as const };
    const retry1 = { ...run("r2", "r1"), status: "failed" as const };
    const a1 = attempt("a1", "r1");
    const a2 = attempt("a2", "r2");
    expect(
      manualContinuationReplaySource(
        run("r3", "r2" as RunId),
        projection([root, retry1], [a1, a2], [turn("a1"), turn("a2")]),
      ),
    ).toBe(root);
  });

  it("still returns undefined for an interrupted source run whose provider turn was already delivered", () => {
    const interrupted = { ...run("r1"), status: "interrupted" as const };
    const a1 = attempt("a1", "r1");
    expect(
      manualContinuationReplaySource(
        run("r2", "r1" as RunId),
        projection([interrupted], [a1], [turn("a1")]),
      ),
    ).toBeUndefined();
  });
});

describe("isRetryableProviderFailure", () => {
  it("accepts retryable transient failure classes and rejects non-retryable or permanent ones", () => {
    expect(isRetryableProviderFailure({ class: "provider_error", retryable: true })).toBe(true);
    expect(isRetryableProviderFailure({ class: "provider_error", retryable: null })).toBe(true);
    expect(isRetryableProviderFailure({ class: "transport_error", retryable: true })).toBe(true);
    expect(isRetryableProviderFailure({ class: "usage_limit", retryable: null })).toBe(true);
    expect(isRetryableProviderFailure({ class: "unknown", retryable: null })).toBe(true);
    expect(isRetryableProviderFailure({ class: "provider_error", retryable: false })).toBe(false);
    expect(isRetryableProviderFailure({ class: "validation_error", retryable: true })).toBe(false);
    expect(isRetryableProviderFailure({ class: "permission_error", retryable: true })).toBe(false);
    expect(isRetryableProviderFailure(null)).toBe(false);
    expect(isRetryableProviderFailure(undefined)).toBe(false);
  });
});

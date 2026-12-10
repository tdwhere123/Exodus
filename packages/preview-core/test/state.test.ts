import { describe, expect, it } from "@effect/vitest";

import {
  BrowserControlInterrupted,
  DIAGNOSTIC_BUFFER_LIMIT,
  ERR_ABORTED_CODE,
  ERR_ABORTED_DESCRIPTION,
  NET_ERROR_CODES,
  SCREENCAST_ACK_PACE_MS,
  SCREENCAST_MOTION_FRAMES,
  SessionControl,
  VIEWER_OUTPUT_LIMIT,
  asRecord,
  compactViewerBacklog,
  computeDesktopNavStatus,
  createScreencastMotionTracker,
  fixedPreviewViewportSize,
  isAbortedNetError,
  modifiersOf,
  nextPreviewZoomLevel,
  nextScreencastAckDelayMs,
  normalizePreviewZoomFactor,
  num,
  parseNetError,
  previewTabKey,
  previewViewportSettingsEqual,
  pushBounded,
  reconcileDesktopNavStatus,
} from "../src/state/index.ts";

describe("SessionControl", () => {
  it("tracks owner, generation, and agent eligibility across take/release/disconnect", async () => {
    let generations = 0;
    const control = new SessionControl("agent-1", () => {
      generations += 1;
    });

    expect(control.controller).toBeNull();
    expect(control.generation).toBe(0);
    expect(control.agentMayAct("agent-1")).toBe(true);
    expect(control.agentMayAct("agent-2")).toBe(false);
    expect(control.agentCanActNow("agent-1")).toBe(true);

    await control.take("viewer-1");
    expect(control.controller).toBe("viewer-1");
    expect(control.generation).toBe(1);
    expect(generations).toBe(1);
    expect(control.agentCanActNow("agent-1")).toBe(false);

    await expect(control.take("viewer-2")).rejects.toThrowError(BrowserControlInterrupted);
    await expect(control.agent("agent-1", async () => "ok")).rejects.toMatchObject({
      _tag: "BrowserControlInterrupted",
      reason: "humanControl",
    });
    await expect(control.agent("agent-2", async () => "ok")).rejects.toMatchObject({
      _tag: "BrowserControlInterrupted",
      reason: "agentMismatch",
    });

    let drained = false;
    let resolveHandoff!: () => void;
    const handoffPromise = new Promise<void>((resolve) => {
      resolveHandoff = resolve;
    });
    control.trackUntilHandoff(handoffPromise);

    const releasePromise = control.release("viewer-1", async () => {
      drained = true;
    });
    expect(control.controller).toBeNull();
    expect(control.generation).toBe(2);

    const nextAgentRun = control.agent("agent-1", async () => {
      expect(drained).toBe(true);
      return "after-release";
    });

    resolveHandoff();
    await releasePromise;
    expect(await nextAgentRun).toBe("after-release");

    await control.take("viewer-1");
    await control.disconnect("viewer-1");
    expect(control.controller).toBeNull();
  });

  it("interrupts queued agent work on takeover and closed tabs", async () => {
    const control = new SessionControl(null);
    let firstStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });
    let releaseCurrent!: () => void;
    const blocking = new Promise<void>((resolve) => {
      releaseCurrent = resolve;
    });
    const running = control.agent("agent-a", async () => {
      firstStarted();
      await blocking;
      return "first";
    });
    const queuedAssertion = expect(
      control.agent("agent-a", async () => "second"),
    ).rejects.toMatchObject({
      _tag: "BrowserControlInterrupted",
      reason: "interrupted",
    });

    await started;
    const takePromise = control.take("viewer-1");
    releaseCurrent();

    expect(await running).toBe("first");
    await queuedAssertion;
    await takePromise;

    await control.close();
    await expect(control.agent("agent-a", async () => "closed")).rejects.toMatchObject({
      _tag: "BrowserControlInterrupted",
      reason: "closed",
    });
  });

  it("coalesces only adjacent waiting humanLatest entries with the same key", async () => {
    const control = new SessionControl(null);
    await control.take("viewer-1");

    const executed: Array<string> = [];
    let firstStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });
    let releaseFirst!: () => void;
    const first = control.human("viewer-1", async () => {
      firstStarted();
      await new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      executed.push("first");
    });
    await started;

    const p1 = control.humanLatest(
      "viewer-1",
      "scroll",
      { dy: 10 },
      async (input) => {
        executed.push(`scroll:${input.dy}`);
      },
      (a, b) => ({ dy: a.dy + b.dy }),
    );
    const p2 = control.humanLatest(
      "viewer-1",
      "scroll",
      { dy: 25 },
      async (input) => {
        executed.push(`scroll:${input.dy}`);
      },
      (a, b) => ({ dy: a.dy + b.dy }),
    );
    const middle = control.human("viewer-1", async () => {
      executed.push("click");
    });
    const p3 = control.humanLatest("viewer-1", "scroll", { dy: 5 }, async (input) => {
      executed.push(`scroll:${input.dy}`);
    });

    releaseFirst();
    await Promise.all([first, p1, p2, middle, p3]);
    expect(executed).toEqual(["first", "scroll:35", "click", "scroll:5"]);
  });
});

describe("navigation & viewport state", () => {
  it("parses known and dynamic net error descriptions", () => {
    expect(parseNetError("net::ERR_CONNECTION_REFUSED at https://127.0.0.1")).toEqual({
      description: "ERR_CONNECTION_REFUSED",
      code: NET_ERROR_CODES.ERR_CONNECTION_REFUSED,
    });
    expect(parseNetError("page.goto: net::ERR_HTTP2_PROTOCOL_ERROR")).toEqual({
      description: "ERR_HTTP2_PROTOCOL_ERROR",
      code: -2,
    });
    expect(parseNetError("Unexpected navigation error")).toEqual({
      description: "Unexpected navigation error",
      code: -2,
    });
    expect(isAbortedNetError(ERR_ABORTED_CODE, null)).toBe(true);
    expect(isAbortedNetError(-2, ERR_ABORTED_DESCRIPTION)).toBe(true);
    expect(isAbortedNetError(-102, "ERR_CONNECTION_REFUSED")).toBe(false);
  });

  it("computes and reconciles desktop nav status cleanly", () => {
    expect(computeDesktopNavStatus({ url: "", title: "", isLoadingMainFrame: false })).toEqual({
      kind: "Idle",
    });
    expect(
      computeDesktopNavStatus({ url: "about:blank", title: "", isLoadingMainFrame: true }),
    ).toEqual({ kind: "Idle" });
    expect(
      computeDesktopNavStatus({
        url: "https://example.com",
        title: "Loading",
        isLoadingMainFrame: true,
      }),
    ).toEqual({ kind: "Loading", url: "https://example.com", title: "Loading" });

    const failed = {
      kind: "LoadFailed" as const,
      url: "https://example.com",
      title: "Failed",
      code: -102,
      description: "ERR_CONNECTION_REFUSED",
    };
    const success = { kind: "Success" as const, url: "https://example.com", title: "Done" };
    expect(reconcileDesktopNavStatus(true, failed, success)).toEqual(failed);
    expect(reconcileDesktopNavStatus(false, failed, success)).toEqual(success);
  });

  it("normalizes zoom factors and steps monotonically", () => {
    expect(normalizePreviewZoomFactor(undefined)).toBe(1);
    expect(normalizePreviewZoomFactor(1.23)).toBe(1.25);
    expect(nextPreviewZoomLevel(1, "in")).toBe(1.1);
    expect(nextPreviewZoomLevel(1, "out")).toBe(0.9);
    expect(nextPreviewZoomLevel(5, "in")).toBe(5);
    expect(nextPreviewZoomLevel(0.25, "out")).toBe(0.25);
  });

  it("compares viewport settings and builds composite tab keys", () => {
    expect(previewViewportSettingsEqual({ _tag: "fill" }, { _tag: "fill" })).toBe(true);
    expect(
      previewViewportSettingsEqual(
        { _tag: "freeform", width: 800, height: 600 },
        { _tag: "freeform", width: 800, height: 600 },
      ),
    ).toBe(true);
    expect(
      previewViewportSettingsEqual({ _tag: "fill" }, { _tag: "freeform", width: 800, height: 600 }),
    ).toBe(false);
    expect(fixedPreviewViewportSize({ _tag: "fill" })).toBeNull();
    expect(fixedPreviewViewportSize({ _tag: "freeform", width: 1280, height: 720 })).toEqual({
      width: 1280,
      height: 720,
    });
    expect(previewTabKey("thread-1", "tab-1")).toBe("thread-1\u0000tab-1");
  });
});

describe("diagnostics & screencast helpers", () => {
  it("enforces bounded ring buffers", () => {
    const buffer: Array<number> = [];
    for (let i = 0; i < DIAGNOSTIC_BUFFER_LIMIT + 5; i += 1) {
      pushBounded(buffer, i);
    }
    expect(buffer).toHaveLength(DIAGNOSTIC_BUFFER_LIMIT);
    expect(buffer[0]).toBe(5);
    expect(buffer.at(-1)).toBe(DIAGNOSTIC_BUFFER_LIMIT + 4);
  });

  it("compacts stalled viewer backlog while retaining latest control & viewport", () => {
    const queued = [
      { _tag: "frame" as const, id: 1 },
      { _tag: "control" as const, gen: 1 },
      { _tag: "viewport" as const, width: 800 },
      { _tag: "popup" as const, id: "p1" },
      { _tag: "frame" as const, id: 2 },
      { _tag: "control" as const, gen: 2 },
    ];
    const compacted = compactViewerBacklog(
      queued,
      { _tag: "viewport" as const, width: 1024 },
      VIEWER_OUTPUT_LIMIT,
    );
    expect(compacted.dropped).toBe(queued);
    expect(compacted.retained).toEqual([
      { _tag: "popup", id: "p1" },
      { _tag: "control", gen: 2 },
      { _tag: "viewport", width: 1024 },
    ]);

    const tinyCompacted = compactViewerBacklog<{
      readonly _tag: string;
      readonly id?: string;
      readonly gen?: number;
      readonly width?: number;
    }>(
      [
        { _tag: "popup", id: "p1" },
        { _tag: "popup", id: "p2" },
        { _tag: "control", gen: 1 },
      ],
      { _tag: "viewport", width: 1024 },
      3,
    );
    expect(tinyCompacted.retained).toEqual([
      { _tag: "popup", id: "p2" },
      { _tag: "control", gen: 1 },
      { _tag: "viewport", width: 1024 },
    ]);
  });

  it("tracks screencast motion scale and ack delay", () => {
    const tracker = createScreencastMotionTracker();
    for (let i = 0; i < SCREENCAST_MOTION_FRAMES - 1; i += 1) {
      expect(tracker.onFrame(1000 + i * 20, 990)).toBeNull();
    }
    expect(tracker.onFrame(1080, 990)).toBe(0.5);
    expect(tracker.onSettled()).toEqual({ restoreFullResolution: true, emitStill: true });
    expect(tracker.onSettled()).toEqual({ restoreFullResolution: false, emitStill: false });
    expect(nextScreencastAckDelayMs(1000, 1030, SCREENCAST_ACK_PACE_MS)).toBe(70);
    expect(nextScreencastAckDelayMs(1000, 1200, SCREENCAST_ACK_PACE_MS)).toBe(0);
  });

  it("validates message record helpers and modifiers", () => {
    expect(asRecord({ a: 1 })).toEqual({ a: 1 });
    expect(asRecord(null)).toBeNull();
    expect(num(42)).toBe(42);
    expect(num(Number.NaN, 7)).toBe(7);
    expect(modifiersOf({ modifiers: 10 })).toBe(10);
    expect(modifiersOf({ modifiers: 16 })).toBe(0);
    expect(modifiersOf({ modifiers: -1 })).toBe(0);
  });
});

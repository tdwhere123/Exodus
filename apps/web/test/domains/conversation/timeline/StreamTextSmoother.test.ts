import { describe, expect, it } from "vite-plus/test";

import { StreamTextSmoother } from "~/domains/conversation/timeline/live/StreamTextSmoother";

function createManualFrames() {
  let nextId = 1;
  const callbacks = new Map<number, FrameRequestCallback>();
  const canceled: number[] = [];

  return {
    canceled,
    requestFrame: (callback: FrameRequestCallback) => {
      const id = nextId++;
      callbacks.set(id, callback);
      return id;
    },
    cancelFrame: (id: number) => {
      canceled.push(id);
      callbacks.delete(id);
    },
    stepAll: (timestamp: number) => {
      const pending = [...callbacks.entries()];
      callbacks.clear();
      for (const [, callback] of pending) {
        callback(timestamp);
      }
    },
    pendingCount: () => callbacks.size,
  };
}

describe("StreamTextSmoother", () => {
  it("cancels a pending frame and accepts the next target when the same row reattaches", () => {
    const frames = createManualFrames();
    const smoother = new StreamTextSmoother("", {
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
      isReducedMotion: () => false,
    });
    smoother.setTarget("first words");
    frames.stepAll(16);
    const prefix = smoother.getSnapshot().text;
    smoother.stop();
    expect(frames.pendingCount()).toBe(0);
    expect(smoother.getSnapshot().text).toBe(prefix);
    smoother.setTarget("first words and next words");
    frames.stepAll(32);
    expect(smoother.getSnapshot().text.length).toBeGreaterThan(prefix.length);
    smoother.stop();
  });

  it("coalesces multiple authoritative appends in one paint and cannot build a fake typing backlog", () => {
    const frames = createManualFrames();
    const smoother = new StreamTextSmoother("Start ", {
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
      isReducedMotion: () => false,
    });
    const snapshots: string[] = [];
    const unsubscribe = smoother.subscribe(() => snapshots.push(smoother.getSnapshot().text));
    const target = "Start streaming actual deltas cleanly without a fake typing effect.";
    smoother.setTarget("Start streaming");
    smoother.setTarget(target);
    expect(smoother.getSnapshot().text).toBe("Start ");
    expect(frames.pendingCount()).toBe(1);
    frames.stepAll(16);
    expect(smoother.getSnapshot()).toEqual({
      text: target,
      appended: target.length - "Start ".length,
    });
    expect(snapshots).toEqual([target]);
    expect(frames.pendingCount()).toBe(0);
    smoother.setTarget(target + " Another real delta.");
    frames.stepAll(32);
    expect(smoother.getSnapshot().text).toBe(target + " Another real delta.");
    expect(snapshots).toHaveLength(2);
    expect(frames.pendingCount()).toBe(0);
    smoother.flush();
    expect(smoother.getSnapshot().appended).toBe(0);
    unsubscribe();
  });

  it("never splits UTF-16 surrogate pairs on intermediate reveal frames", () => {
    const frames = createManualFrames();
    const smoother = new StreamTextSmoother("", {
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
      isReducedMotion: () => false,
    });

    const seen: string[] = [];
    smoother.subscribe(() => {
      seen.push(smoother.getSnapshot().text);
    });

    const text = "Hello 🎉🚀✨ done";
    smoother.setTarget("Hello \uD83C", true);
    frames.stepAll(16);
    expect(smoother.getSnapshot().text).toBe("Hello ");
    expect(frames.pendingCount()).toBe(0);
    smoother.setTarget(text, true);

    let tick = 16;
    while (frames.pendingCount() > 0 && tick < 500) {
      frames.stepAll(tick);
      tick += 16;
    }

    expect(smoother.getSnapshot().text).toBe(text);
    for (const chunk of seen) {
      expect(chunk).not.toMatch(/[\uD800-\uDBFF]$/);
    }
  });

  it("reveals whole grapheme clusters across mixed Chinese, combining accents and joined emoji", () => {
    const frames = createManualFrames();
    const smoother = new StreamTextSmoother("", {
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
      isReducedMotion: () => false,
    });
    const text = "看👩🏽‍💻和🇨🇳，café · café · 👩‍👩‍👦‍👦，下一行。";
    const boundaries = new Set(
      [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].map(
        ({ index, segment }) => index + segment.length,
      ),
    );
    smoother.setTarget(text);
    for (let tick = 16; frames.pendingCount() && tick < 500; tick += 16) {
      frames.stepAll(tick);
      const displayed = smoother.getSnapshot().text;
      expect(text.startsWith(displayed)).toBe(true);
      expect(boundaries.has(displayed.length)).toBe(true);
    }
    expect(smoother.getSnapshot().text).toBe(text);
  });

  it("snaps immediately on prefers-reduced-motion, flush(), and prefix replacement", () => {
    const frames = createManualFrames();
    let reducedMotion = false;
    const smoother = new StreamTextSmoother("Prefix ", {
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
      isReducedMotion: () => reducedMotion,
    });

    smoother.setTarget("Prefix with pending text", true);
    expect(frames.pendingCount()).toBe(1);

    // Terminal state flush snaps immediately and cancels scheduled frame.
    smoother.flush("Prefix with terminal text.");
    expect(frames.pendingCount()).toBe(0);
    expect(frames.canceled.length).toBe(1);
    expect(smoother.getSnapshot().text).toBe("Prefix with terminal text.");

    // Non-append replacement snaps immediately without partial prefix mix.
    smoother.setTarget("Recovered response", true);
    expect(smoother.getSnapshot()).toEqual({ text: "Recovered response", appended: 0 });

    // Reduced motion reveals deltas immediately.
    reducedMotion = true;
    smoother.setTarget("Recovered response expanded", true);
    expect(smoother.getSnapshot().text).toBe("Recovered response expanded");
    expect(frames.pendingCount()).toBe(0);
  });
});

import { useEffect, useState } from "react";

interface FrameReport {
  readonly frames: number;
  /** Frames that took longer than two 60 Hz frame budgets. */
  readonly slowFrames: number;
  readonly worstFrameMs: number;
  /** `null` when the browser has no Long Animation Frames API. */
  readonly longAnimationFrames: number | null;
  readonly blockingMs: number | null;
}

const SLOW_FRAME_MS = 1000 / 30;
const REPORT_INTERVAL_MS = 500;
const EMPTY_REPORT: FrameReport = {
  frames: 0,
  slowFrames: 0,
  worstFrameMs: 0,
  longAnimationFrames: null,
  blockingMs: null,
};

function supportsLongAnimationFrames(): boolean {
  return (
    typeof PerformanceObserver !== "undefined" &&
    PerformanceObserver.supportedEntryTypes.includes("long-animation-frame")
  );
}

/**
 * Coarse runtime evidence for a lab run: frame gaps measured with rAF plus Long Animation Frame
 * entries where available. It flags a run worth profiling; a DevTools trace remains the proof.
 * Remount the consumer to start a fresh measurement window.
 */
export function useFrameReport(): FrameReport {
  const [report, setReport] = useState<FrameReport>(EMPTY_REPORT);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- publishes throttled rAF and PerformanceObserver measurements
  useEffect(() => {
    const loafSupported = supportsLongAnimationFrames();
    let frames = 0;
    let slowFrames = 0;
    let worstFrameMs = 0;
    let longAnimationFrames = 0;
    let blockingMs = 0;
    let previous: number | null = null;
    let lastReport: number | null = null;
    let frameId = 0;

    const observer = loafSupported
      ? new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            longAnimationFrames += 1;
            const blocking = (entry as PerformanceEntry & { blockingDuration?: number })
              .blockingDuration;
            blockingMs += blocking ?? 0;
          }
        })
      : null;
    observer?.observe({ type: "long-animation-frame", buffered: false });

    const onFrame = (timestamp: number) => {
      if (previous !== null) {
        const gap = timestamp - previous;
        frames += 1;
        if (gap > SLOW_FRAME_MS) slowFrames += 1;
        worstFrameMs = Math.max(worstFrameMs, gap);
      }
      previous = timestamp;
      if (lastReport === null) lastReport = timestamp;
      if (timestamp - lastReport >= REPORT_INTERVAL_MS) {
        lastReport = timestamp;
        setReport({
          frames,
          slowFrames,
          worstFrameMs: Math.round(worstFrameMs),
          longAnimationFrames: loafSupported ? longAnimationFrames : null,
          blockingMs: loafSupported ? Math.round(blockingMs) : null,
        });
      }
      frameId = requestAnimationFrame(onFrame);
    };
    frameId = requestAnimationFrame(onFrame);

    return () => {
      cancelAnimationFrame(frameId);
      observer?.disconnect();
    };
  }, []);

  return report;
}

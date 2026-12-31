import { readDomReducedMotion, useExodusReducedMotion } from "~/ui/motion/motionTokens";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { type StreamFrame, useStreamInk } from "./useStreamInk";

export interface StreamTextSmootherOptions {
  readonly requestFrame?: (callback: FrameRequestCallback) => number;
  readonly cancelFrame?: (id: number) => void;
  readonly isReducedMotion?: () => boolean;
}

// Coalesce authoritative text at the screen cadence. Never synthesize partial
// Markdown prefixes: that makes headings, emphasis, and wrapping repeatedly
// reflow. The rendered ink layer alone controls optical reveal.
const MIN_PAINT_INTERVAL_MS = 40;

/** A presentation-only buffer for the currently visible streaming tail.
 * Terminal settlement, a rewrite, reduced motion and parked views flush immediately.
 */
export class StreamTextSmoother {
  private target: string;
  private frame: StreamFrame;
  private streaming = false;
  private frameId: number | null = null;
  private lastPaintAt: number | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly requestFrame: ((callback: FrameRequestCallback) => number) | null;
  private readonly cancelFrame: ((id: number) => void) | null;
  private readonly reducedMotionCheck: () => boolean;

  constructor(initialText = "", options: StreamTextSmootherOptions = {}) {
    this.target = initialText;
    this.frame = { text: initialText, appended: 0 };
    this.requestFrame =
      options.requestFrame ??
      (typeof requestAnimationFrame === "function"
        ? (callback) => requestAnimationFrame(callback)
        : null);
    this.cancelFrame =
      options.cancelFrame ??
      (typeof cancelAnimationFrame === "function" ? (id) => cancelAnimationFrame(id) : null);
    this.reducedMotionCheck = options.isReducedMotion ?? readDomReducedMotion;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly getSnapshot = () => this.frame;

  setTarget(nextText: string, streaming = true): void {
    this.target = nextText;
    this.streaming = streaming;
    if (!streaming || this.reducedMotionCheck() || this.requestFrame === null) {
      this.flush(nextText);
      return;
    }
    if (!nextText.startsWith(this.frame.text)) {
      this.frame = { text: nextText, appended: 0 };
      this.cancelPendingFrame();
      this.emit();
      return;
    }
    if (nextText.length <= this.frame.text.length) {
      return;
    }
    this.scheduleFrame();
  }

  flush(nextText: string = this.target): void {
    this.target = nextText;
    this.stop();
    if (this.frame.text !== nextText || this.frame.appended !== 0) {
      this.frame = { text: nextText, appended: 0 };
      this.emit();
    }
  }

  stop(): void {
    this.cancelPendingFrame();
    this.streaming = false;
  }

  private scheduleFrame(): void {
    if (this.frameId !== null || this.requestFrame === null) return;
    this.frameId = this.requestFrame(this.handleFrame);
  }

  private cancelPendingFrame(): void {
    if (this.frameId !== null && this.cancelFrame !== null) {
      this.cancelFrame(this.frameId);
    }
    this.frameId = null;
    this.lastPaintAt = null;
  }

  private readonly handleFrame = (timestamp: number): void => {
    this.frameId = null;
    if (!this.streaming) return;
    if (this.reducedMotionCheck()) {
      this.flush(this.target);
      return;
    }
    // Provider deltas can end mid-surrogate; wait for the actual continuation.
    const next = /[\uD800-\uDBFF]$/u.test(this.target) ? this.target.slice(0, -1) : this.target;
    if (next.length <= this.frame.text.length) return;
    if (this.lastPaintAt !== null && timestamp - this.lastPaintAt < MIN_PAINT_INTERVAL_MS) {
      this.scheduleFrame();
      return;
    }
    this.publish(next, timestamp);
  };

  private publish(text: string, timestamp: number): void {
    const appended = text.length - this.frame.text.length;
    if (appended <= 0) return;
    this.frame = { text, appended };
    this.lastPaintAt = timestamp;
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

export function useSmoothedStreamText(text: string, streaming: boolean, visible: boolean) {
  const reducedMotion = useExodusReducedMotion();
  const active = streaming && visible && !reducedMotion;
  const wasActive = useRef(active);
  const [smoother] = useState(() => new StreamTextSmoother(text));
  const frame = useSyncExternalStore(
    smoother.subscribe,
    smoother.getSnapshot,
    smoother.getSnapshot,
  );

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- coalesces the external authoritative stream into bounded committed frames and flushes synchronously on terminal settlement
  useEffect(() => {
    // Resuming a parked timeline must not replay a backlog as new prose.
    const resume = !wasActive.current;
    wasActive.current = active;
    if (!active || resume) {
      smoother.flush(text);
      return;
    }
    smoother.setTarget(text, true);
  }, [smoother, text, active]);

  // React can reattach this row with the same smoother. useSyncExternalStore owns its subscription.
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- cancel the pending frame while the row is detached
  useEffect(() => () => smoother.stop(), [smoother]);

  const rootRef = useStreamInk(active ? frame : null);
  return { text: active ? frame.text : text, rootRef };
}

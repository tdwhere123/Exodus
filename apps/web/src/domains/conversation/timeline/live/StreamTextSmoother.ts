import { useReducedMotion } from "motion/react";
import { useEffect, useState, useSyncExternalStore } from "react";

export interface StreamTextSmootherOptions {
  readonly requestFrame?: (callback: FrameRequestCallback) => number;
  readonly cancelFrame?: (id: number) => void;
  readonly isReducedMotion?: () => boolean;
}

function isReducedMotionPreferred(): boolean {
  return (
    (typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches) ||
    (typeof document !== "undefined" && document.documentElement.dataset.exReducedMotion === "true")
  );
}

function clampSurrogateBoundary(text: string, index: number): number {
  if (index <= 0 || index >= text.length) return index;
  const previousCode = text.charCodeAt(index - 1);
  if (previousCode >= 0xd800 && previousCode <= 0xdbff) {
    return index + 1;
  }
  return index;
}

/**
 * View-transient rAF text revealer for active assistant streaming rows.
 * Never mutates client-runtime authoritative execution state and snaps immediately on flush().
 */
export class StreamTextSmoother {
  private target: string;
  private displayed: string;
  private streaming = false;
  private frameId: number | null = null;
  private lastFrameTime: number | null = null;
  private disposed = false;
  private readonly listeners = new Set<() => void>();
  private readonly requestFrame: ((callback: FrameRequestCallback) => number) | null;
  private readonly cancelFrame: ((id: number) => void) | null;
  private readonly reducedMotionCheck: () => boolean;

  constructor(initialText = "", options: StreamTextSmootherOptions = {}) {
    this.target = initialText;
    this.displayed = initialText;
    this.requestFrame =
      options.requestFrame ??
      (typeof requestAnimationFrame === "function"
        ? (callback) => requestAnimationFrame(callback)
        : null);
    this.cancelFrame =
      options.cancelFrame ??
      (typeof cancelAnimationFrame === "function" ? (id) => cancelAnimationFrame(id) : null);
    this.reducedMotionCheck = options.isReducedMotion ?? isReducedMotionPreferred;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly getSnapshot = (): string => this.displayed;

  setTarget(nextText: string, streaming = true): void {
    if (this.disposed) return;
    this.target = nextText;
    this.streaming = streaming;
    if (!streaming || this.reducedMotionCheck() || this.requestFrame === null) {
      this.flush(nextText);
      return;
    }
    if (!nextText.startsWith(this.displayed)) {
      this.displayed = nextText;
      this.cancelPendingFrame();
      this.lastFrameTime = null;
      this.emit();
      return;
    }
    if (nextText.length <= this.displayed.length) {
      this.cancelPendingFrame();
      this.lastFrameTime = null;
      return;
    }
    this.scheduleFrame();
  }

  flush(nextText: string = this.target): void {
    this.target = nextText;
    this.streaming = false;
    this.cancelPendingFrame();
    this.lastFrameTime = null;
    if (this.displayed !== nextText) {
      this.displayed = nextText;
      this.emit();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.cancelPendingFrame();
    this.listeners.clear();
  }

  private scheduleFrame(): void {
    if (this.disposed || this.frameId !== null || this.requestFrame === null) return;
    this.frameId = this.requestFrame(this.handleFrame);
  }

  private cancelPendingFrame(): void {
    if (this.frameId !== null && this.cancelFrame !== null) {
      this.cancelFrame(this.frameId);
    }
    this.frameId = null;
  }

  private readonly handleFrame = (timestamp: number): void => {
    this.frameId = null;
    if (this.disposed) return;
    if (!this.streaming || this.reducedMotionCheck()) {
      this.flush(this.target);
      return;
    }
    const backlog = this.target.length - this.displayed.length;
    if (backlog <= 0) {
      this.lastFrameTime = null;
      return;
    }
    const dt =
      this.lastFrameTime === null ? 16 : Math.max(1, Math.min(timestamp - this.lastFrameTime, 48));
    this.lastFrameTime = timestamp;
    const step = Math.max(2, Math.ceil((backlog * dt) / 85));
    const nextEnd = clampSurrogateBoundary(
      this.target,
      Math.min(this.target.length, this.displayed.length + step),
    );
    const nextDisplayed = this.target.slice(0, nextEnd);
    if (nextDisplayed !== this.displayed) {
      this.displayed = nextDisplayed;
      this.emit();
    }
    if (nextEnd < this.target.length) {
      this.scheduleFrame();
    } else {
      this.lastFrameTime = null;
    }
  };

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

export function useSmoothedStreamText(text: string, streaming: boolean): string {
  const reducedMotion = useReducedMotion() === true;
  const [smoother] = useState(() => new StreamTextSmoother(text));
  const displayed = useSyncExternalStore(smoother.subscribe, smoother.getSnapshot, () => text);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- drives the external rAF text smoother and flushes synchronously on terminal settlement
  useEffect(() => {
    if (!streaming || reducedMotion || isReducedMotionPreferred()) {
      smoother.flush(text);
      return;
    }
    smoother.setTarget(text, true);
  }, [smoother, text, streaming, reducedMotion]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- cancels any scheduled animation frame when the row unmounts
  useEffect(() => () => smoother.dispose(), [smoother]);

  return !streaming || reducedMotion ? text : displayed;
}

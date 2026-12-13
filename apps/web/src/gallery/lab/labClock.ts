import { useSyncExternalStore } from "react";

interface LabClockSnapshot {
  readonly timeMs: number;
  readonly playing: boolean;
  readonly speed: number;
  /** Increments whenever playback restarts or rewinds, so variants can reset per-run view state. */
  readonly runId: number;
}

export interface LabFrameScheduler {
  readonly request: (callback: FrameRequestCallback) => number;
  readonly cancel: (id: number) => void;
}

const browserFrames: LabFrameScheduler = {
  request: (callback) => requestAnimationFrame(callback),
  cancel: (id) => cancelAnimationFrame(id),
};

/** Longest step one frame may advance, so a backgrounded tab does not jump to the end. */
const MAX_FRAME_STEP_MS = 100;

/**
 * Virtual playback clock for lab experiments. Every variant derives its scripted state from the
 * same time value, so alternatives stay comparable and any moment can be reproduced by seeking.
 */
export class LabClock {
  private snapshot: LabClockSnapshot;
  private durationMs: number;
  private frameId: number | null = null;
  private lastTimestamp: number | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(
    initial: {
      readonly durationMs: number;
      readonly timeMs?: number;
      readonly playing?: boolean;
      readonly speed?: number;
    },
    private readonly frames: LabFrameScheduler = browserFrames,
  ) {
    this.durationMs = Math.max(0, initial.durationMs);
    const timeMs = clamp(initial.timeMs ?? 0, 0, this.durationMs);
    this.snapshot = {
      timeMs,
      playing: (initial.playing ?? false) && timeMs < this.durationMs,
      speed: initial.speed ?? 1,
      runId: 0,
    };
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly getSnapshot = (): LabClockSnapshot => this.snapshot;

  get duration(): number {
    return this.durationMs;
  }

  play(): void {
    if (this.snapshot.playing) return;
    if (this.snapshot.timeMs >= this.durationMs) {
      this.update({ timeMs: 0, runId: this.snapshot.runId + 1 });
    }
    this.update({ playing: true });
    this.schedule();
  }

  pause(): void {
    if (!this.snapshot.playing) return;
    this.stopFrames();
    this.update({ playing: false });
  }

  toggle(): void {
    if (this.snapshot.playing) this.pause();
    else this.play();
  }

  restart(): void {
    this.stopFrames();
    this.update({ timeMs: 0, playing: true, runId: this.snapshot.runId + 1 });
    this.schedule();
  }

  seek(timeMs: number): void {
    const next = clamp(timeMs, 0, this.durationMs);
    const rewinds = next < this.snapshot.timeMs;
    this.lastTimestamp = null;
    this.update({
      timeMs: next,
      runId: rewinds ? this.snapshot.runId + 1 : this.snapshot.runId,
      playing: this.snapshot.playing && next < this.durationMs,
    });
    if (!this.snapshot.playing) this.stopFrames();
  }

  setSpeed(speed: number): void {
    if (speed > 0 && speed !== this.snapshot.speed) this.update({ speed });
  }

  setDuration(durationMs: number): void {
    this.durationMs = Math.max(0, durationMs);
    this.stopFrames();
    this.update({
      timeMs: 0,
      playing: this.snapshot.playing && this.durationMs > 0,
      runId: this.snapshot.runId + 1,
    });
    if (this.snapshot.playing) this.schedule();
  }

  /** Stops the frame loop while the page is unmounted; playback state is kept for `resume`. */
  suspend(): void {
    this.stopFrames();
  }

  resume(): void {
    if (this.snapshot.playing) this.schedule();
  }

  private schedule(): void {
    if (this.frameId !== null) return;
    this.frameId = this.frames.request(this.tick);
  }

  private stopFrames(): void {
    if (this.frameId !== null) this.frames.cancel(this.frameId);
    this.frameId = null;
    this.lastTimestamp = null;
  }

  private readonly tick = (timestamp: number): void => {
    this.frameId = null;
    if (!this.snapshot.playing) return;
    const elapsed =
      this.lastTimestamp === null ? 0 : Math.min(timestamp - this.lastTimestamp, MAX_FRAME_STEP_MS);
    this.lastTimestamp = timestamp;
    const timeMs = Math.min(this.durationMs, this.snapshot.timeMs + elapsed * this.snapshot.speed);
    if (timeMs >= this.durationMs) {
      this.lastTimestamp = null;
      this.update({ timeMs, playing: false });
      return;
    }
    if (timeMs !== this.snapshot.timeMs) this.update({ timeMs });
    this.schedule();
  };

  private update(patch: Partial<LabClockSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Subscribes to one derived value of the clock. Return a primitive from `select`: the component
 * re-renders only when that value changes, not on every animation frame.
 */
export function useLabClockValue<T extends string | number | boolean>(
  clock: LabClock,
  select: (snapshot: LabClockSnapshot) => T,
): T {
  return useSyncExternalStore(clock.subscribe, () => select(clock.getSnapshot()));
}

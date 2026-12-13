import { describe, expect, it } from "vite-plus/test";

import { LabClock, type LabFrameScheduler } from "~/gallery/lab/labClock";
import {
  STREAM_SCHEDULES,
  STREAMING_SCRIPTS,
  buildStreamSchedule,
  revealedLength,
} from "~/gallery/lab/streaming/streamingScript";

function manualFrames() {
  const pending = new Map<number, FrameRequestCallback>();
  let nextId = 1;
  const scheduler: LabFrameScheduler = {
    request: (callback) => {
      const id = nextId++;
      pending.set(id, callback);
      return id;
    },
    cancel: (id) => {
      pending.delete(id);
    },
  };
  const step = (timestamp: number) => {
    const callbacks = [...pending.values()];
    pending.clear();
    for (const callback of callbacks) callback(timestamp);
  };
  return { scheduler, step, pendingCount: () => pending.size };
}

describe("lab clock", () => {
  it("advances by frame time scaled by speed and pauses at the end of the run", () => {
    const frames = manualFrames();
    const clock = new LabClock({ durationMs: 1000, playing: true, speed: 2 }, frames.scheduler);
    expect(frames.pendingCount()).toBe(0);
    clock.resume();
    frames.step(0);
    frames.step(100);
    expect(clock.getSnapshot().timeMs).toBe(200);
    frames.step(400);
    // A single frame advances at most 100 ms of wall time, so a stalled tab cannot skip the run.
    expect(clock.getSnapshot().timeMs).toBe(400);
    for (let timestamp = 500; timestamp <= 800; timestamp += 100) frames.step(timestamp);
    expect(clock.getSnapshot()).toMatchObject({ timeMs: 1000, playing: false });
    expect(frames.pendingCount()).toBe(0);
  });

  it("keeps playing after the page suspends and resumes the frame loop on remount", () => {
    const frames = manualFrames();
    const clock = new LabClock({ durationMs: 1000, playing: true }, frames.scheduler);
    clock.resume();
    clock.suspend();
    expect(frames.pendingCount()).toBe(0);
    clock.resume();
    frames.step(0);
    frames.step(100);
    expect(clock.getSnapshot()).toMatchObject({ timeMs: 100, playing: true });
  });

  it("starts a new run when rewinding or restarting but not when seeking forward", () => {
    const frames = manualFrames();
    const clock = new LabClock({ durationMs: 1000, timeMs: 300 }, frames.scheduler);
    expect(clock.getSnapshot()).toMatchObject({ playing: false, runId: 0 });
    clock.seek(600);
    expect(clock.getSnapshot()).toMatchObject({ timeMs: 600, runId: 0 });
    clock.seek(100);
    expect(clock.getSnapshot()).toMatchObject({ timeMs: 100, runId: 1 });
    clock.restart();
    expect(clock.getSnapshot()).toMatchObject({ timeMs: 0, playing: true, runId: 2 });
    clock.pause();
    expect(frames.pendingCount()).toBe(0);
  });

  it("replays from zero when play is pressed at the end", () => {
    const frames = manualFrames();
    const clock = new LabClock({ durationMs: 500, timeMs: 500 }, frames.scheduler);
    clock.play();
    expect(clock.getSnapshot()).toMatchObject({ timeMs: 0, playing: true, runId: 1 });
  });
});

describe("streaming lab schedule", () => {
  it("is deterministic for a seed and reveals the whole reply in ascending steps", () => {
    const { reply } = STREAMING_SCRIPTS.zh;
    expect(buildStreamSchedule(reply, 7)).toEqual(STREAM_SCHEDULES.zh);
    const { times, ends, durationMs } = STREAM_SCHEDULES.zh;
    expect(times.length).toBe(ends.length);
    for (let index = 1; index < times.length; index++) {
      expect(times[index]).toBeGreaterThan(times[index - 1]!);
      expect(ends[index]).toBeGreaterThan(ends[index - 1]!);
    }
    expect(ends.at(-1)).toBe(reply.length);
    expect(durationMs).toBeGreaterThan(times.at(-1)!);
  });

  it("reveals nothing before the first chunk and the full reply after the last one", () => {
    const schedule = STREAM_SCHEDULES.en;
    expect(revealedLength(schedule, 0)).toBe(0);
    expect(revealedLength(schedule, schedule.times[0]! - 1)).toBe(0);
    expect(revealedLength(schedule, schedule.times[0]!)).toBe(schedule.ends[0]);
    expect(revealedLength(schedule, schedule.durationMs)).toBe(STREAMING_SCRIPTS.en.reply.length);
  });
});

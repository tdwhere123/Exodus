import { RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "vite-plus/test";

import {
  TERMINAL_INTERRUPT,
  terminalThreadActivity,
} from "~/domains/environment/terminal/terminalTakeover";

describe("terminal takeover", () => {
  it("interrupts with ETX only while that thread has an active run", () => {
    expect(TERMINAL_INTERRUPT).toBe("\u0003");
    const threadId = ThreadId.make("thread-1");
    const runId = RunId.make("run-1");
    expect(
      terminalThreadActivity(
        [{ id: threadId, runtime: { status: "running", activeRunId: runId } as never }],
        threadId,
      ),
    ).toEqual({ active: true, runId });
    expect(
      terminalThreadActivity(
        [{ id: threadId, runtime: { status: "idle", activeRunId: null } as never }],
        threadId,
      ),
    ).toEqual({ active: false, runId: null });
    expect(terminalThreadActivity([], threadId)).toEqual({ active: false, runId: null });
  });
});

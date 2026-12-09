import { RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "vite-plus/test";

import {
  TERMINAL_INTERRUPT,
  terminalInterruptOffer,
  terminalThreadActivity,
} from "~/domains/environment/terminal/terminalTakeover";

describe("terminal takeover", () => {
  it("keeps a user terminal interrupt separate from a running Bot", () => {
    expect(TERMINAL_INTERRUPT).toBe("\u0003");
    const threadId = ThreadId.make("thread-1");
    const runId = RunId.make("run-1");
    const running = terminalThreadActivity(
      [{ id: threadId, runtime: { status: "running", activeRunId: runId } as never }],
      threadId,
    );
    expect(running).toEqual({ active: true, runId });
    const userShell = terminalInterruptOffer({
      sessionLive: true,
      threadRunActive: running.active,
    });
    const idleThread = terminalInterruptOffer({ sessionLive: true, threadRunActive: false });
    expect(userShell).toEqual({ kind: "process", pausesBot: false });
    expect(idleThread).toEqual(userShell);
    expect(terminalInterruptOffer({ sessionLive: false, threadRunActive: running.active })).toEqual(
      { kind: "none", pausesBot: false },
    );
  });

  it("does not report a run for an idle thread", () => {
    const threadId = ThreadId.make("thread-1");
    expect(
      terminalThreadActivity(
        [{ id: threadId, runtime: { status: "idle", activeRunId: null } as never }],
        threadId,
      ),
    ).toEqual({ active: false, runId: null });
    expect(terminalThreadActivity([], threadId)).toEqual({ active: false, runId: null });
  });
});

import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@exodus/client-runtime/execution";
import type { RunId, ThreadId } from "@exodus/contracts/protocol/identity";

/** ASCII ETX. The PTY treats it as an interrupt; Exodus does not lock the OS process. */
export const TERMINAL_INTERRUPT = "\u0003";

export function terminalThreadActivity(
  shells: readonly Pick<EnvironmentThreadShell, "id" | "runtime">[],
  threadId: ThreadId | null,
): { readonly active: boolean; readonly runId: RunId | null } {
  if (threadId === null) return { active: false, runId: null };
  const shell = shells.find((candidate) => candidate.id === threadId);
  const runId = shell?.runtime?.activeRunId ?? null;
  if (!shell || !threadRuntimeIsActive(shell.runtime) || runId === null) {
    return { active: false, runId: null };
  }
  return { active: true, runId };
}

/**
 * Ctrl+C reaches only this PTY. A running Bot on the thread does not own the shell,
 * so the offer never claims to pause that run.
 */
export function terminalInterruptOffer(input: {
  readonly sessionLive: boolean;
  readonly threadRunActive: boolean;
}): { readonly kind: "none" | "process"; readonly pausesBot: false } {
  return {
    kind: input.sessionLive ? "process" : "none",
    pausesBot: false,
  };
}
import type { TerminalSessionState } from "@exodus/client-runtime/workspace";
export type TerminalWorkspaceStatus =
  | "connecting"
  | "live"
  | "closing"
  | "close_unknown"
  | "exited"
  | "unavailable"
  | "error";
export function statusFromSession(
  sessionStatus: TerminalSessionState["status"] | undefined,
  hasError: string | null,
): TerminalWorkspaceStatus {
  if (sessionStatus === "exited" || sessionStatus === "closed") return "exited";
  if (hasError) return "error";
  if (sessionStatus === "running") return "live";
  if (sessionStatus === "error") return "error";
  return "connecting";
}

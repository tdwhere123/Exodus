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

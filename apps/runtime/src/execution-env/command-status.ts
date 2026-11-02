/**
 * Disposition of a managed command after it leaves the live process table.
 * Restart / cancel must not invent an exit code when the true status is unknown.
 */

export type ManagedCommandDisposition =
  | { readonly kind: "completed"; readonly exitCode: number }
  | { readonly kind: "interrupted"; readonly reason: "cancel" | "timeout" | "shutdown" }
  | { readonly kind: "unknown"; readonly reason: "restart_orphan" | "lost" };

/** Map a live run outcome to a durable disposition — never fabricate exitCode. */
export function dispositionFromLiveOutcome(outcome: {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut?: boolean;
  aborted?: boolean;
}): ManagedCommandDisposition {
  if (outcome.timedOut) {
    return { kind: "interrupted", reason: "timeout" };
  }
  if (outcome.aborted) {
    return { kind: "interrupted", reason: "cancel" };
  }
  if (typeof outcome.exitCode === "number") {
    return { kind: "completed", exitCode: outcome.exitCode };
  }
  // Signal death without a recorded cancel/timeout: still not a fabricated success.
  if (outcome.signal) {
    return { kind: "interrupted", reason: "shutdown" };
  }
  return { kind: "unknown", reason: "lost" };
}

/** Mark a command that was running before a runtime restart. */
export function dispositionForRestartOrphan(): ManagedCommandDisposition {
  return { kind: "unknown", reason: "restart_orphan" };
}

export function hasExitCode(
  d: ManagedCommandDisposition,
): d is Extract<ManagedCommandDisposition, { kind: "completed" }> {
  return d.kind === "completed";
}

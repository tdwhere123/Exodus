import {
  isDeliveredProviderTurn,
  type ExecutionRun,
  type ExecutionThreadProjection,
} from "@exodus/contracts/execution";

export function unsentManualContinuationSource(
  run: Pick<ExecutionRun, "manualContinuationOfRunId"> | undefined,
  projection: Pick<ExecutionThreadProjection, "runs" | "attempts" | "providerTurns">,
) {
  let sourceId = run?.manualContinuationOfRunId;
  if (sourceId === undefined) return undefined;
  const runs = new Map(projection.runs.map((source) => [source.id, source]));
  const acceptedAttempts = new Set(
    projection.providerTurns.filter(isDeliveredProviderTurn).map((turn) => turn.runAttemptId),
  );
  const deliveredRuns = new Set(
    projection.attempts
      .filter((attempt) => acceptedAttempts.has(attempt.id))
      .map((attempt) => attempt.runId),
  );
  const visited = new Set<ExecutionRun["id"]>();
  while (sourceId !== undefined && !visited.has(sourceId)) {
    visited.add(sourceId);
    const source = runs.get(sourceId);
    if (source === undefined) return undefined;
    if (deliveredRuns.has(source.id)) return undefined;
    if (source.manualContinuationOfRunId === undefined) return source;
    sourceId = source.manualContinuationOfRunId;
  }
  return undefined;
}

/**
 * Resolves the root run whose original user message should be replayed when starting a manual
 * continuation: first any undelivered chain, else a failed source run chain (e.g. provider 500
 * retry) walked back to the root run that owns the user message.
 */
export function manualContinuationReplaySource(
  run: Pick<ExecutionRun, "manualContinuationOfRunId"> | undefined,
  projection: Pick<ExecutionThreadProjection, "runs" | "attempts" | "providerTurns">,
) {
  const unsent = unsentManualContinuationSource(run, projection);
  if (unsent !== undefined) return unsent;
  const directSourceId = run?.manualContinuationOfRunId;
  if (directSourceId === undefined) return undefined;
  const runs = new Map(projection.runs.map((source) => [source.id, source]));
  const directSource = runs.get(directSourceId);
  if (directSource?.status !== "failed") return undefined;
  const visited = new Set<ExecutionRun["id"]>();
  let current: ExecutionRun | undefined = directSource;
  while (current !== undefined && !visited.has(current.id)) {
    visited.add(current.id);
    if (current.manualContinuationOfRunId === undefined) return current;
    current = runs.get(current.manualContinuationOfRunId);
  }
  return undefined;
}

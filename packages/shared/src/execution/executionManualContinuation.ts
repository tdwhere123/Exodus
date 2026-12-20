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

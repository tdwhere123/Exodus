import { isExecutionWorkActive, type ExecutionSubagent } from "@exodus/contracts/execution";
import { formatDuration as formatDurationCopy } from "./orchestrationTimingCopy.ts";

export function deriveSubagentElapsedMs(
  agent: {
    readonly status: ExecutionSubagent["status"];
    readonly startedAt: string | null;
    readonly completedAt: string | null;
  },
  nowMs: number,
): number | null {
  if (agent.startedAt === null) return null;
  const end = isExecutionWorkActive(agent.status)
    ? nowMs
    : agent.completedAt === null
      ? null
      : Date.parse(agent.completedAt);
  if (end === null) return null;
  const start = Date.parse(agent.startedAt);
  return Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : null;
}

export function formatDuration(durationMs: number): string {
  return formatDurationCopy(durationMs);
}

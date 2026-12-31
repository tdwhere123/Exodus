import type { WorkflowRun, WorkflowStep } from "@exodus/contracts/workflow";

export interface RecordedLane {
  readonly step: WorkflowStep;
  readonly offset: number | null;
  readonly span: number | null;
  readonly durationMs: number | null;
  readonly open: boolean;
}
const dateMs = (value: string | null) => {
  if (value === null) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
};

/** A visual layout of the records already produced by the workflow runtime.
 * A still-running step only reaches the latest observed run timestamp.
 * No clock-derived estimate, synthesized step, or assumed progress is inserted. */
export function recordedWorkflowLanes(run: WorkflowRun, steps: readonly WorkflowStep[]) {
  const runStart = dateMs(run.startedAt);
  const observed = dateMs(run.endedAt ?? run.updatedAt);
  const intervals = steps.map((step) => {
    const start = dateMs(step.startedAt);
    const end = dateMs(step.endedAt);
    const open = step.status === "running" && step.endedAt === null;
    const last = end ?? (open ? observed : null);
    return { step, start, end, last, open };
  });
  const starts = [runStart, ...intervals.map((i) => i.start)].filter(
    (x): x is number => x !== null,
  );
  const ends = [observed, ...intervals.flatMap((i) => [i.start, i.last])].filter(
    (x): x is number => x !== null,
  );
  const min = starts.length ? Math.min(...starts) : null;
  const max = ends.length ? Math.max(...ends) : null;
  const width = min !== null && max !== null && max >= min ? Math.max(1, max - min) : null;
  const rows: RecordedLane[] = intervals.map(({ step, start, end, last, open }) => {
    const valid =
      min !== null && width !== null && start !== null && last !== null && last >= start;
    return {
      step,
      offset: valid ? (start - min) / width : null,
      span: valid ? (last - start) / width : null,
      durationMs: start !== null && end !== null && end >= start ? end - start : null,
      open,
    };
  });
  return {
    startMs: min,
    observedMs: max,
    rows: rows.sort(
      (a, b) => (dateMs(a.step.startedAt) ?? Infinity) - (dateMs(b.step.startedAt) ?? Infinity),
    ),
  };
}

/** Server's default title is workflow plus the idempotency key. Manual UI
 * starts use a UUID key; preserve meaningful keys and user-provided titles. */
export function workflowDisplayTitle(run: WorkflowRun) {
  if (!run.title) return run.workflow;
  const prefix = run.workflow + " ";
  const suffix = run.title.startsWith(prefix) ? run.title.slice(prefix.length) : "";
  return /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(suffix) ? run.workflow : run.title;
}

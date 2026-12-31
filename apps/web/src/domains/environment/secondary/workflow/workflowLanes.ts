import type { WorkflowNode, WorkflowRun, WorkflowStep } from "@exodus/contracts/workflow";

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

/** A live time ruler advances across a stable, round time window. The empty
 * right-hand part is only unused display space, never a completion estimate. */
export function workflowLiveAxisDuration(elapsedMs: number) {
  const target = Math.max(10_000, elapsedMs * 1.25);
  const decade = 10 ** Math.floor(Math.log10(target));
  return ([1, 1.5, 2, 3, 5, 7.5, 10].find((factor) => factor * decade >= target) ?? 10) * decade;
}

/** A visual layout of the records already produced by the workflow runtime.
 * A still-running step only reaches the latest observed run timestamp.
 * A connected, open run may extend a currently open interval by measured elapsed
 * time since its latest receipt; completed endpoints remain unchanged. */
export function recordedWorkflowLanes(
  run: WorkflowRun,
  steps: readonly WorkflowStep[],
  liveObservedMs?: number,
  windowed = false,
) {
  const runStart = dateMs(run.startedAt);
  const recordedTimes = [
    dateMs(run.endedAt ?? run.updatedAt),
    ...steps.flatMap((step) => [dateMs(step.startedAt), dateMs(step.endedAt)]),
  ].filter((value): value is number => value !== null);
  const recorded = recordedTimes.length > 0 ? Math.max(...recordedTimes) : null;
  const observed =
    run.endedAt === null && liveObservedMs !== undefined && recorded !== null
      ? Math.max(recorded, liveObservedMs)
      : recorded;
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
  const elapsed = min !== null && max !== null && max >= min ? max - min : null;
  const width =
    elapsed === null ? null : windowed ? workflowLiveAxisDuration(elapsed) : Math.max(1, elapsed);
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
    axisMs: width ?? 0,
    observedFraction: elapsed === null || width === null ? 0 : elapsed / width,
    rows: rows.sort(
      (a, b) => (dateMs(a.step.startedAt) ?? Infinity) - (dateMs(b.step.startedAt) ?? Infinity),
    ),
  };
}

export interface WorkflowTrack {
  readonly id: string;
  readonly title: string | null;
  readonly kind: "main" | "branch" | "worker" | "agent" | "recorded";
  readonly steps: RecordedLane[];
}

function planTracks(nodes: readonly WorkflowNode[]) {
  const outgoing = new Map<string, number>();
  const ancestors = new Map<string, Set<string>>();
  const assigned = new Map<string, string>();
  const tracks = new Map<string, WorkflowTrack>([
    ["main", { id: "main", title: null, kind: "main", steps: [] }],
  ]);
  for (const node of nodes)
    for (const edge of node.inputs) outgoing.set(edge.from, (outgoing.get(edge.from) ?? 0) + 1);
  const makeTrack = (node: WorkflowNode) => {
    tracks.set(node.id, {
      id: node.id,
      title: node.id,
      kind: node.kind === "worker" ? "worker" : "branch",
      steps: [],
    });
    return node.id;
  };
  for (const node of nodes) {
    const parents = node.inputs.map((edge) => edge.from);
    const upstream = new Set(parents.flatMap((id) => [id, ...(ancestors.get(id) ?? [])]));
    ancestors.set(node.id, upstream);
    let track: string;
    if (parents.length === 0) {
      track = assigned.size === 0 && node.kind !== "worker" ? "main" : makeTrack(node);
    } else if (parents.length === 1) {
      const parent = parents[0]!;
      const previous = assigned.get(parent) ?? "main";
      track =
        node.kind === "worker" || (outgoing.get(parent) ?? 0) > 1
          ? makeTrack(node)
          : node.kind === "output" && tracks.get(previous)?.kind === "worker"
            ? "main"
            : previous;
    } else {
      // A join returns to the closest shared ancestor's branch. Not a guessed dependency.
      const common = [...assigned.keys()]
        .reverse()
        .find((id) => parents.every((parent) => parent === id || ancestors.get(parent)?.has(id)));
      track =
        node.kind === "worker"
          ? makeTrack(node)
          : common
            ? (assigned.get(common) ?? "main")
            : "main";
    }
    assigned.set(node.id, track);
  }
  return { tracks, assigned };
}

function addUnplannedTracks(rows: readonly RecordedLane[], tracks: Map<string, WorkflowTrack>) {
  const parallel: WorkflowTrack[] = [];
  for (const row of rows) {
    const { step, offset } = row;
    // Provider threads are actual agent thread identities; other lanes just pack non-overlapping
    // recorded intervals. Neither is evidence of a causal relationship.
    if (step.kind === "agent" || step.threadId) {
      const id = step.threadId
        ? "thread:" + JSON.stringify([step.environmentId, step.threadId])
        : "agent:" + step.name;
      const track: WorkflowTrack = tracks.get(id) ?? {
        id,
        title: step.name,
        kind: "agent",
        steps: [],
      };
      track.steps.push(row);
      tracks.set(id, track);
      continue;
    }
    const previous = parallel.find((lane) => {
      const last = lane.steps.at(-1);
      return (
        offset !== null &&
        last?.offset !== null &&
        last?.offset !== undefined &&
        last.span !== null &&
        !last.open &&
        last.offset + last.span <= offset
      );
    });
    if (previous) {
      previous.steps.push(row);
    } else {
      const id = "recorded:" + parallel.length;
      const track: WorkflowTrack = { id, title: null, kind: "recorded", steps: [row] };
      parallel.push(track);
      tracks.set(id, track);
    }
  }
}

/** Tracks group actual steps by the registered DAG, or by recorded concurrency when
 * a script workflow has no plan. Only observed dependency endpoints form links. */
export function workflowTrackLayout(
  run: WorkflowRun,
  steps: readonly WorkflowStep[],
  nodes: readonly WorkflowNode[] = [],
  liveObservedMs?: number,
  windowed = false,
) {
  const layout = recordedWorkflowLanes(run, steps, liveObservedMs, windowed);
  const { tracks, assigned } = planTracks(nodes);
  const unknown: RecordedLane[] = [];
  for (const row of layout.rows) {
    const id = assigned.get(row.step.name);
    if (id !== undefined) tracks.get(id)!.steps.push(row);
    else unknown.push(row);
  }
  addUnplannedTracks(unknown, tracks);
  const lanes = [...tracks.values()].filter(
    (track) => track.steps.length || (windowed && nodes.length > 0 && track.id !== "main"),
  );
  const position = new Map(
    lanes.flatMap((lane, i) => lane.steps.map((row) => [row.step.name, { row, lane: i }] as const)),
  );
  const links = nodes.flatMap((node) =>
    node.inputs.flatMap((edge) => {
      const from = position.get(edge.from),
        to = position.get(node.id);
      if (
        !from ||
        !to ||
        from.row.offset === null ||
        from.row.span === null ||
        from.row.step.status !== "completed" ||
        from.row.open ||
        to.row.offset === null ||
        from.row.offset + from.row.span > to.row.offset + 1e-7
      )
        return [];
      return [
        {
          id: JSON.stringify([edge.from, node.id]),
          fromLane: from.lane,
          toLane: to.lane,
          from: from.row.offset + from.row.span,
          to: to.row.offset,
        },
      ];
    }),
  );
  return { ...layout, lanes, links };
}

export function workflowDurationLabel(ms: number, locale: string) {
  return new Intl.NumberFormat(locale, {
    maximumFractionDigits: 1,
    style: "unit",
    unit: "second",
    unitDisplay: "short",
  }).format(ms / 1000);
}

/** Server's default title is workflow plus the idempotency key. Manual UI
 * starts use a UUID key; preserve meaningful keys and user-provided titles. */
export function workflowDisplayTitle(run: WorkflowRun) {
  if (!run.title) return run.workflow;
  const prefix = run.workflow + " ";
  const suffix = run.title.startsWith(prefix) ? run.title.slice(prefix.length) : "";
  return /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(suffix) ? run.workflow : run.title;
}

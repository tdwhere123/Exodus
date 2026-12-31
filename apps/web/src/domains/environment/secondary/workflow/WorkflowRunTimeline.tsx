import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { T, useGT, useLocale } from "gt-react";
import type { WorkflowNode, WorkflowRun, WorkflowStep } from "@exodus/contracts/workflow";
import { Check, Clock, GitBranch, Robot, Wrench, Pause, ArrowCounterClockwise } from "~/ui/icons";
import { Play } from "@phosphor-icons/react";
import { Tooltip, TooltipTrigger, TooltipPopup } from "~/ui/overlays/tooltip";
import {
  workflowDurationLabel,
  workflowTrackLayout,
  type RecordedLane,
  type WorkflowTrack,
} from "./workflowLanes";
import { WorkflowModelMarks, type WorkflowModelsByStep } from "./WorkflowModelMarks";
import { WorkflowWorkerMonitor, WorkflowRunEvidenceRefresh } from "./WorkflowWorkerMonitor";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import "./workflow-timeline.css";

const HEIGHT = 44;
const WIDTH = 1000;
type Layout = ReturnType<typeof workflowTrackLayout>;
type SelectStep = (name: string) => void;
const percent = (value: number) => value * 100 + "%";

function useOpenRunClock(
  run: WorkflowRun,
  steps: readonly WorkflowStep[],
  observedAt: string | undefined,
  live: boolean,
  connected: boolean,
) {
  const [clock, setClock] = useState<number | undefined>(undefined);
  const recorded = Math.max(
    ...[run.updatedAt, observedAt, ...steps.flatMap((step) => [step.startedAt, step.endedAt])]
      .filter((value): value is string => typeof value === "string")
      .map(Date.parse)
      .filter(Number.isFinite),
  );
  // Only estimate elapsed wall time while a connected run is actually active.
  // Anchor on the read snapshot's server clock (old Hosts fall back to the
  // latest recorded step), not the run lifecycle's CAS updatedAt timestamp.
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- local clock between authoritative observations
  useEffect(() => {
    if (!live || !Number.isFinite(recorded)) return;
    const receipt = performance.now();
    const tick = () => {
      if (!document.hidden)
        setClock((previous) =>
          Math.max(previous ?? recorded, recorded + performance.now() - receipt),
        );
    };
    tick();
    const timer = window.setInterval(tick, 120);
    return () => window.clearInterval(timer);
  }, [live, recorded]);
  if (run.endedAt !== null) return undefined;
  if (live) return Math.max(recorded, clock ?? recorded);
  // An offline live run stops advancing. A paused run uses its real lifecycle timestamp.
  return !connected && run.status !== "paused" ? clock : undefined;
}

function useRunPlayback(done: boolean, duration: number) {
  const [cursor, setCursor] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const now = done ? (cursor ?? 1) : 1;
  const atEnd = now >= 1;
  // Only replay a completed, recorded run when explicitly requested.
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- a timer advances only explicit playback
  useEffect(() => {
    if (!done || !playing || duration <= 0 || atEnd) return;
    let last = performance.now();
    const timer = window.setInterval(() => {
      const current = performance.now();
      const elapsed = current - last;
      last = current;
      setCursor((value) => Math.min(1, (value ?? 0) + (elapsed * speed) / duration));
    }, 32);
    return () => window.clearInterval(timer);
  }, [done, duration, playing, atEnd, speed]);
  return {
    now,
    speed,
    changeSpeed: () => setSpeed((value) => (value === 1 ? 4 : value === 4 ? 16 : 1)),
    playing: done && playing && now < 1,
    pause: () => setPlaying(false),
    scrub: (value: number) => {
      setPlaying(false);
      setCursor(value);
    },
    toggle: () => {
      if (now >= 1) {
        setCursor(0);
        setPlaying(true);
      } else setPlaying((value) => !value);
    },
  };
}

function trackName(track: WorkflowTrack, index: number, gt: ReturnType<typeof useGT>) {
  return (
    track.title ??
    (track.kind === "main" ? gt("Workflow") : gt("Execution lane {number}", { number: index + 1 }))
  );
}

function WorkflowLinks({
  layout,
  now,
  replay,
}: {
  readonly layout: Layout;
  readonly now: number;
  readonly replay: boolean;
}) {
  return (
    <svg
      aria-hidden="true"
      data-slot="workflow-track-links"
      viewBox={`0 0 ${WIDTH} ${layout.lanes.length * HEIGHT}`}
      preserveAspectRatio="none"
    >
      {layout.links
        .filter((link) => replay || now >= link.to)
        .map((link) => {
          const x = link.from * WIDTH,
            end = link.to * WIDTH;
          const y = (link.fromLane + 0.5) * HEIGHT,
            ey = (link.toLane + 0.5) * HEIGHT;
          const mid = x + (end - x) / 2;
          return (
            <path
              key={link.id}
              d={`M ${x} ${y} C ${mid} ${y}, ${mid} ${ey}, ${end} ${ey}`}
              vectorEffect="non-scaling-stroke"
              data-branch={link.fromLane !== link.toLane || undefined}
              data-future={now < link.to || undefined}
            />
          );
        })}
    </svg>
  );
}

function TrackBar({
  row,
  now,
  selected,
  onSelect,
}: {
  readonly row: RecordedLane;
  readonly now: number;
  readonly selected: boolean;
  readonly onSelect: SelectStep;
}) {
  const gt = useGT(),
    locale = useLocale();
  const { step, offset, span, open } = row;
  if (offset === null || span === null || offset > now) return null;
  const end = offset + span;
  const visible = Math.max(0, Math.min(span, now - offset));
  const status = now < end || open ? "running" : step.status;
  const label =
    row.durationMs === null
      ? gt("In progress")
      : workflowDurationLabel(
          span > 0 ? (row.durationMs * visible) / span : row.durationMs,
          locale,
        );
  return (
    <Tooltip>
      <TooltipTrigger
        type="button"
        data-slot="workflow-track-bar"
        data-kind={step.kind}
        data-status={status}
        data-point={visible < 0.015 || undefined}
        aria-label={step.name + " · " + label}
        aria-pressed={selected}
        onClick={() => onSelect(step.name)}
        style={{ insetInlineStart: percent(offset), inlineSize: percent(visible) }}
      >
        {visible >= 0.14 && <span>{step.name}</span>}
      </TooltipTrigger>
      <TooltipPopup>
        {step.name} · {label}
      </TooltipPopup>
    </Tooltip>
  );
}

function TrackPlot({
  layout,
  now,
  lane,
  selected,
  models,
  onSelect,
  replay,
}: {
  readonly layout: Layout;
  readonly now: number;
  readonly lane: WorkflowTrack;
  readonly selected: string;
  readonly models?: WorkflowModelsByStep | undefined;
  readonly onSelect: SelectStep;
  readonly replay: boolean;
}) {
  const gt = useGT(),
    locale = useLocale();
  const duration = layout.axisMs;
  return (
    <div data-slot="workflow-track-grid">
      <div data-slot="workflow-track-labels">
        {layout.lanes.map((track, i) => {
          const Icon =
            track.kind === "worker" || track.kind === "agent"
              ? Robot
              : track.kind === "main"
                ? Wrench
                : GitBranch;
          const reached = track.steps.filter((row) => row.offset !== null && row.offset <= now);
          const evidence = (now === 1 ? track.steps : reached).flatMap((row) => {
            const model = models?.get(row.step.name);
            return model ? [model] : [];
          });
          const active = reached.some(
            (row) =>
              row.open || (row.offset !== null && row.span !== null && now < row.offset + row.span),
          );
          const finished =
            track.steps.length > 0 &&
            reached.length === track.steps.length &&
            track.steps.every(
              (row) =>
                !row.open &&
                row.step.status === "completed" &&
                row.offset !== null &&
                row.span !== null &&
                row.offset + row.span <= now,
            );
          return (
            <button
              key={track.id}
              type="button"
              aria-pressed={track.id === lane.id}
              aria-label={trackName(track, i, gt)}
              data-slot="workflow-track-label"
              data-active={active || undefined}
              data-pending={reached.length === 0 || undefined}
              disabled={reached.length === 0}
              onClick={() => {
                const step = reached.at(-1) ?? track.steps[0];
                if (step) onSelect(step.step.name);
              }}
            >
              {evidence.length ? (
                <WorkflowModelMarks evidence={evidence} />
              ) : finished && track.kind !== "worker" && track.kind !== "agent" ? (
                <Check size={14} aria-hidden />
              ) : (
                <Icon size={14} aria-hidden />
              )}
              <span>{trackName(track, i, gt)}</span>
              {active && <i data-slot="workflow-lane-active" aria-hidden="true" />}
              {(track.kind === "worker" || track.kind === "agent") && !evidence.length && (
                <span className="sr-only">
                  <T>Model unavailable</T>
                </span>
              )}
              {finished &&
                (evidence.length > 0 || track.kind === "worker" || track.kind === "agent") && (
                  <Check size={12} aria-hidden />
                )}
            </button>
          );
        })}
      </div>
      <div
        data-slot="workflow-track-plot"
        style={{ "--workflow-now": percent(now) } as CSSProperties}
      >
        <WorkflowLinks layout={layout} now={now} replay={replay} />
        {layout.lanes.map((track) => (
          <div
            data-slot="workflow-track-row"
            key={track.id}
            data-selected={track.id === lane.id || undefined}
          >
            {replay &&
              track.steps.map((row) =>
                row.offset !== null && row.span !== null && row.offset + row.span > now ? (
                  <span
                    key={row.step.name + ":future"}
                    data-slot="workflow-track-ghost"
                    aria-hidden="true"
                    style={{ insetInlineStart: percent(row.offset), inlineSize: percent(row.span) }}
                  />
                ) : null,
              )}
            {track.steps.map((row) => (
              <TrackBar
                key={row.step.name}
                row={row}
                now={now}
                selected={row.step.name === selected}
                onSelect={onSelect}
              />
            ))}
          </div>
        ))}
        <div
          data-slot="workflow-track-playhead"
          aria-hidden="true"
          style={{ insetInlineStart: percent(now) }}
        >
          <span>{workflowDurationLabel(now * duration, locale)}</span>
        </div>
      </div>
      <div />
      <div data-slot="workflow-track-ruler">
        {[0, 0.25, 0.5, 0.75, 1].map((fraction) => (
          <span key={fraction}>{workflowDurationLabel(duration * fraction, locale)}</span>
        ))}
      </div>
    </div>
  );
}

function TrackTranscript({
  layout,
  selected,
  now,
  onSelect,
  monitor,
  models,
}: {
  readonly layout: Layout;
  readonly selected: string;
  readonly now: number;
  readonly onSelect: SelectStep;
  readonly monitor?: ReactNode;
  readonly models?: WorkflowModelsByStep | undefined;
}) {
  const locale = useLocale();
  const rows = layout.rows.filter((row) =>
    row.offset === null ? now >= layout.observedFraction : row.offset <= now,
  );
  const active = rows.find((row) => row.step.name === selected) ?? rows.at(-1);
  const step = active?.step;
  const settled =
    !!active &&
    !active.open &&
    (now >= layout.observedFraction ||
      (active.offset !== null && active.span !== null && active.offset + active.span <= now));
  const symbols = {
    agent: Robot,
    wait: Clock,
    sleep: Clock,
    ask: GitBranch,
    step: Wrench,
  } as const;
  return (
    <div data-slot="workflow-track-transcript">
      <div>
        <h4>
          <T>Recorded steps</T>
        </h4>
        <ol>
          {rows.map((row) => {
            const Icon = symbols[row.step.kind];
            const model = models?.get(row.step.name);
            const finished =
              !row.open && row.offset !== null && row.span !== null && row.offset + row.span <= now;
            return (
              <li key={row.step.name}>
                <button
                  type="button"
                  aria-pressed={active?.step.name === row.step.name}
                  data-active={!finished || undefined}
                  onClick={() => onSelect(row.step.name)}
                >
                  <small>
                    {row.offset === null
                      ? "·"
                      : workflowDurationLabel(row.offset * layout.axisMs, locale)}
                  </small>
                  {model ? (
                    <WorkflowModelMarks evidence={[model]} />
                  ) : finished && row.step.status === "completed" ? (
                    <Check size={14} aria-hidden />
                  ) : (
                    <Icon size={14} aria-hidden />
                  )}
                  <span>{row.step.name}</span>
                  {finished && row.durationMs !== null && (
                    <small>{workflowDurationLabel(row.durationMs, locale)}</small>
                  )}
                </button>
              </li>
            );
          })}
        </ol>
      </div>
      {step ? (
        <div data-slot="workflow-track-result">
          <strong>{step.name}</strong>
          {step.attempts > 1 && (
            <p>
              <T>Latest recorded attempt</T> · {step.attempts}
            </p>
          )}
          {(settled || now >= layout.observedFraction) &&
            step.detail !== null &&
            step.kind !== "sleep" && <p>{step.detail}</p>}
          {settled && step.status === "completed" ? (
            <>
              {step.result !== null && (
                <pre>
                  {typeof step.result === "string"
                    ? step.result
                    : JSON.stringify(step.result, null, 2)}
                </pre>
              )}
              {step.said && <p>{step.said}</p>}
              {step.result === null && !step.said && (
                <span>
                  <T>Completed</T>
                </span>
              )}
            </>
          ) : monitor && !settled ? (
            monitor
          ) : settled && step.status === "failed" ? (
            <span>
              <T>Failed</T>
            </span>
          ) : (
            <span>
              <T>In progress</T>
            </span>
          )}
        </div>
      ) : (
        <p>
          <T>Pending</T>
        </p>
      )}
    </div>
  );
}

export function WorkflowRunTimeline({
  run,
  steps,
  nodes,
  connected = true,
  observedAt,
  environmentId,
  refresh,
  selected,
  models,
  onSelect,
}: {
  readonly run: WorkflowRun;
  readonly steps: readonly WorkflowStep[];
  readonly nodes?: readonly WorkflowNode[] | undefined;
  readonly connected?: boolean;
  readonly observedAt?: string | undefined;
  readonly environmentId?: EnvironmentId | undefined;
  readonly refresh?: (() => void) | undefined;
  readonly models?: WorkflowModelsByStep | undefined;
  readonly selected: string;
  readonly onSelect: SelectStep;
}) {
  const gt = useGT(),
    locale = useLocale();
  const done = run.endedAt !== null;
  const live = connected && !done && (run.status === "running" || run.status === "waiting");
  const observed = useOpenRunClock(run, steps, observedAt, live, connected);
  const layout = workflowTrackLayout(run, steps, nodes, observed, !done);
  const duration = Math.max(0, (layout.observedMs ?? 0) - (layout.startMs ?? 0));
  const playback = useRunPlayback(done, duration);
  const now = done ? playback.now : layout.observedFraction;
  const reached = layout.rows.filter((row) => row.offset !== null && row.offset <= now);
  const activeRows = reached.filter(
    (row) => row.open || (row.span !== null && now < row.offset! + row.span),
  );
  const completed = reached.filter(
    (row) =>
      !row.open &&
      row.step.status === "completed" &&
      row.span !== null &&
      row.offset! + row.span <= now,
  );
  const selectedRow = !playback.playing
    ? reached.find((row) => row.step.name === selected)
    : undefined;
  const current =
    selectedRow ??
    activeRows.at(-1) ??
    [...reached].sort((a, b) => b.offset! + (b.span ?? 0) - a.offset! - (a.span ?? 0))[0];
  const lane =
    layout.lanes.find((track) => track.steps.some((row) => row.step.name === current?.step.name)) ??
    layout.lanes[0];
  const select = (name: string) => {
    playback.pause();
    onSelect(name);
  };
  return (
    <section
      data-slot="workflow-lanes"
      data-timeline-state={done ? "recorded" : live ? "live" : "paused"}
    >
      {live && environmentId && refresh && (
        <WorkflowRunEvidenceRefresh
          environmentId={environmentId}
          runId={run.runId}
          steps={steps}
          refresh={refresh}
        />
      )}
      <header>
        <div>
          <h3>
            <T>Workflow activity</T>
          </h3>
          <div data-slot="workflow-time-summary">
            <strong>{workflowDurationLabel(layout.axisMs * now, locale)}</strong>
            {done && <span> / {workflowDurationLabel(duration, locale)}</span>}
            <span data-slot="workflow-clock-status">
              {done ? (
                playback.now < 1 ? (
                  <T>Replay</T>
                ) : (
                  <T>Recorded run</T>
                )
              ) : !connected ? (
                <T>Disconnected</T>
              ) : run.status === "waiting" ? (
                <T>Waiting</T>
              ) : live ? (
                <T>Live</T>
              ) : (
                <T>Paused</T>
              )}
            </span>
          </div>
        </div>
        {done && duration > 0 && (
          <div data-slot="workflow-replay-controls">
            <button
              type="button"
              data-slot="workflow-playback"
              onClick={() => {
                if (playback.now >= 1) onSelect("");
                playback.toggle();
              }}
              aria-label={
                playback.playing ? gt("Pause") : playback.now >= 1 ? gt("Replay run") : gt("Play")
              }
            >
              {playback.playing ? (
                <Pause size={15} />
              ) : playback.now >= 1 ? (
                <ArrowCounterClockwise size={15} />
              ) : (
                <Play size={15} />
              )}
              <span>
                {playback.playing ? gt("Pause") : playback.now >= 1 ? gt("Replay run") : gt("Play")}
              </span>
            </button>
            <button
              type="button"
              data-slot="workflow-playback-speed"
              onClick={playback.changeSpeed}
              aria-label={gt("Playback speed")}
            >
              {playback.speed}×
            </button>
          </div>
        )}
      </header>
      {lane ? (
        <>
          <div data-slot="workflow-current-activity">
            <span>
              <Check size={13} aria-hidden /> {completed.length} / {steps.length} <T>steps done</T>
            </span>
            {activeRows.length > 0 ? (
              <span data-slot="workflow-current-steps">
                <i aria-hidden="true" />
                {activeRows.map((row) => row.step.name).join(" · ")}
              </span>
            ) : (
              current && <span data-slot="workflow-current-steps">{current.step.name}</span>
            )}
          </div>
          <TrackPlot
            layout={layout}
            now={now}
            lane={lane}
            selected={current?.step.name ?? ""}
            models={models}
            onSelect={select}
            replay={done && now < 1}
          />
          {done && duration > 0 && (
            <input
              data-slot="workflow-scrubber"
              aria-label={gt("Run playback position")}
              type="range"
              min={0}
              max={1}
              step={0.001}
              value={now}
              style={{ "--workflow-scrub-position": percent(now) } as CSSProperties}
              onChange={(e) => {
                onSelect("");
                playback.scrub(Number(e.currentTarget.value));
              }}
            />
          )}
          <TrackTranscript
            models={models}
            layout={layout}
            selected={current?.step.name ?? ""}
            now={now}
            onSelect={select}
            monitor={
              !done &&
              current?.open &&
              current.step.kind === "agent" &&
              current.step.status === "running" ? (
                <WorkflowWorkerMonitor
                  key={current.step.name}
                  environmentId={environmentId}
                  step={current.step}
                  connected={live}
                  refresh={refresh}
                />
              ) : undefined
            }
          />
        </>
      ) : (
        <p>
          <T>No steps recorded.</T>
        </p>
      )}
      {done && playback.now === 1 && run.result !== null && (
        <section data-slot="workflow-run-outcome">
          <strong>
            <T>Result</T>
          </strong>
          <pre>
            {typeof run.result === "string" ? run.result : JSON.stringify(run.result, null, 2)}
          </pre>
        </section>
      )}
    </section>
  );
}

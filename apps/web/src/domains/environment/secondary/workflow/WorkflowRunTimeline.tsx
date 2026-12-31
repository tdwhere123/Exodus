import { useEffect, useState, type CSSProperties } from "react";
import { T, useGT, useLocale } from "gt-react";
import type { WorkflowNode, WorkflowRun, WorkflowStep } from "@exodus/contracts/workflow";
import { Check, Clock, GitBranch, Robot, Wrench, Pause, ArrowCounterClockwise } from "~/ui/icons";
import { Play } from "@phosphor-icons/react";
import { Tooltip, TooltipTrigger, TooltipPopup } from "~/ui/overlays/tooltip";
import { workflowTrackLayout, type RecordedLane, type WorkflowTrack } from "./workflowLanes";
import { WorkflowModelMarks, type WorkflowModelsByStep } from "./WorkflowModelMarks";
import "./workflow-timeline.css";

const HEIGHT = 44;
const WIDTH = 1000;
type Layout = ReturnType<typeof workflowTrackLayout>;
type SelectStep = (name: string) => void;
const percent = (value: number) => value * 100 + "%";

function durationLabel(ms: number, locale: string) {
  const seconds = ms / 1000;
  return new Intl.NumberFormat(locale, {
    maximumFractionDigits: 1,
    style: "unit",
    unit: "second",
    unitDisplay: "short",
  }).format(seconds);
}

function useOpenRunClock(run: WorkflowRun, live: boolean) {
  const [clock, setClock] = useState<number | undefined>(undefined);
  const recorded = Date.parse(run.updatedAt);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Observe actual elapsed client time since a server receipt only while a known interval remains open and connected.
  useEffect(() => {
    if (!live || !Number.isFinite(recorded)) return;
    const receipt = performance.now();
    const tick = () => {
      if (!document.hidden) setClock(recorded + performance.now() - receipt);
    };
    tick();
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
  }, [live, recorded]);
  return run.endedAt === null && clock !== undefined ? Math.max(recorded, clock) : undefined;
}

function useRunPlayback(done: boolean, duration: number) {
  const [cursor, setCursor] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const now = done ? (cursor ?? 1) : 1;
  const atEnd = now >= 1;
  // Only replay a completed, recorded run when explicitly requested.
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- A timer advances replay only during explicit playback and is cleaned up on pause or unmount.
  useEffect(() => {
    if (!done || !playing || duration <= 0 || atEnd) return;
    let last = performance.now();
    const timer = window.setInterval(() => {
      const current = performance.now();
      const elapsed = current - last;
      last = current;
      setCursor((value) => Math.min(1, (value ?? 0) + elapsed / duration));
    }, 40);
    return () => window.clearInterval(timer);
  }, [done, duration, playing, atEnd]);
  return {
    now,
    playing: done && playing && now < 1,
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

function WorkflowLinks({ layout, now }: { readonly layout: Layout; readonly now: number }) {
  return (
    <svg
      aria-hidden="true"
      data-slot="workflow-track-links"
      viewBox={`0 0 ${WIDTH} ${layout.lanes.length * HEIGHT}`}
      preserveAspectRatio="none"
    >
      {layout.links
        .filter((link) => now >= link.to)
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
      : durationLabel(span > 0 ? (row.durationMs * visible) / span : row.durationMs, locale);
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
}: {
  readonly layout: Layout;
  readonly now: number;
  readonly lane: WorkflowTrack;
  readonly selected: string;
  readonly models?: WorkflowModelsByStep | undefined;
  readonly onSelect: SelectStep;
}) {
  const gt = useGT(),
    locale = useLocale();
  const duration = Math.max(0, (layout.observedMs ?? 0) - (layout.startMs ?? 0));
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
          const finished =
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
              data-slot="workflow-track-label"
              onClick={() => onSelect(reached.at(-1)?.step.name ?? track.steps[0]!.step.name)}
            >
              {evidence.length ? (
                <WorkflowModelMarks evidence={evidence} />
              ) : finished && track.kind !== "worker" && track.kind !== "agent" ? (
                <Check size={14} aria-hidden />
              ) : (
                <Icon size={14} aria-hidden />
              )}
              <span>{trackName(track, i, gt)}</span>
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
      <div data-slot="workflow-track-plot">
        <WorkflowLinks layout={layout} now={now} />
        {layout.lanes.map((track) => (
          <div
            data-slot="workflow-track-row"
            key={track.id}
            data-selected={track.id === lane.id || undefined}
          >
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
        />
      </div>
      <div />
      <div data-slot="workflow-track-ruler">
        {[0, 0.25, 0.5, 0.75, 1].map((fraction) => (
          <span key={fraction}>{durationLabel(duration * fraction, locale)}</span>
        ))}
      </div>
    </div>
  );
}

function TrackTranscript({
  lane,
  selected,
  now,
  onSelect,
}: {
  readonly lane: WorkflowTrack;
  readonly selected: string;
  readonly now: number;
  readonly onSelect: SelectStep;
}) {
  const locale = useLocale();
  const rows = lane.steps.filter((row) => (row.offset === null ? now === 1 : row.offset <= now));
  const active = rows.find((row) => row.step.name === selected) ?? rows.at(-1);
  const step = active?.step;
  const settled =
    active &&
    !active.open &&
    (now === 1 ||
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
      <ol>
        {rows.map((row) => {
          const Icon = symbols[row.step.kind];
          return (
            <li key={row.step.name}>
              <button
                type="button"
                aria-pressed={active?.step.name === row.step.name}
                onClick={() => onSelect(row.step.name)}
              >
                <Icon size={14} aria-hidden />
                <span>{row.step.name}</span>
                {row.durationMs !== null &&
                  row.offset !== null &&
                  row.span !== null &&
                  row.offset + row.span <= now && (
                    <small>{durationLabel(row.durationMs, locale)}</small>
                  )}
              </button>
            </li>
          );
        })}
      </ol>
      {step ? (
        <div data-slot="workflow-track-result">
          <strong>{step.name}</strong>
          {(settled || now === 1) && step.detail !== null && step.kind !== "sleep" && (
            <p>{step.detail}</p>
          )}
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
  selected,
  models,
  onSelect,
}: {
  readonly run: WorkflowRun;
  readonly steps: readonly WorkflowStep[];
  readonly nodes?: readonly WorkflowNode[] | undefined;
  readonly connected?: boolean;
  readonly models?: WorkflowModelsByStep | undefined;
  readonly selected: string;
  readonly onSelect: SelectStep;
}) {
  const gt = useGT(),
    locale = useLocale();
  const live =
    connected &&
    run.endedAt === null &&
    (run.status === "running" || run.status === "waiting") &&
    steps.some((step) => step.status === "running" && step.endedAt === null);
  const observed = useOpenRunClock(run, live);
  const layout = workflowTrackLayout(run, steps, nodes, observed);
  const done = run.endedAt !== null;
  const duration = Math.max(0, (layout.observedMs ?? 0) - (layout.startMs ?? 0));
  const playback = useRunPlayback(done, duration);
  const lane =
    layout.lanes.find((track) => track.steps.some((row) => row.step.name === selected)) ??
    layout.lanes.find((track) => track.steps.some((row) => row.step.status === "failed")) ??
    layout.lanes[0];
  const active =
    lane?.steps.find((row) => row.step.name === selected) ??
    lane?.steps.find((row) => row.step.status === "failed") ??
    lane?.steps.at(-1);
  return (
    <section data-slot="workflow-lanes">
      <header>
        <div>
          <h3>
            <T>Workflow activity</T>
          </h3>
          <span>
            {durationLabel(duration * playback.now, locale)} / {durationLabel(duration, locale)}
          </span>
        </div>
        {done && duration > 0 && (
          <button
            type="button"
            data-slot="workflow-playback"
            onClick={playback.toggle}
            aria-label={
              playback.playing ? gt("Pause") : playback.now >= 1 ? gt("Replay run") : gt("Play")
            }
          >
            {playback.playing ? (
              <Pause size={16} />
            ) : playback.now >= 1 ? (
              <ArrowCounterClockwise size={16} />
            ) : (
              <Play size={16} />
            )}
          </button>
        )}
      </header>
      {lane ? (
        <>
          <TrackPlot
            layout={layout}
            now={playback.now}
            lane={lane}
            selected={active?.step.name ?? ""}
            models={models}
            onSelect={onSelect}
          />
          {done && duration > 0 && (
            <input
              data-slot="workflow-scrubber"
              aria-label={gt("Run playback position")}
              type="range"
              min={0}
              max={1}
              step={0.001}
              value={playback.now}
              style={{ "--workflow-scrub-position": percent(playback.now) } as CSSProperties}
              onChange={(e) => playback.scrub(Number(e.currentTarget.value))}
            />
          )}
          <TrackTranscript
            lane={lane}
            selected={active?.step.name ?? ""}
            now={playback.now}
            onSelect={onSelect}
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

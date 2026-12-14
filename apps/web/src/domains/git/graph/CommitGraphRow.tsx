import { useGT } from "gt-react";
import type { CSSProperties } from "react";

import { GitBranch, Globe, Tag } from "~/ui/icons";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import type { GitCommitSummary } from "../workbench/gitWorkbenchTypes";
import { getGraphLaneColor, type CommitLaneRowLayout } from "./commitLanes";

const ROW_HEIGHT = 32;
const CENTER_Y = ROW_HEIGHT / 2;
const LANE_PITCH = 14;
const TURN_RADIUS = 10;
const LANE_ORIGIN_X = 9;
const STROKE_WIDTH = 1.45;

function laneX(lane: number): number {
  return LANE_ORIGIN_X + lane * LANE_PITCH;
}

interface LaneSegmentProps {
  readonly from: number;
  readonly to: number;
  readonly next: CommitLaneRowLayout | undefined;
  readonly color: number;
  readonly existingRail?: boolean;
}

function lanePath({ from, to, next, existingRail }: LaneSegmentProps) {
  const joins = next?.incomingFromTop.some((edge) => edge.lane === to);
  const x1 = laneX(from);
  const x2 = laneX(next && joins ? next.laneIndex : to);
  const bottom = next ? CENTER_Y + ROW_HEIGHT : ROW_HEIGHT;
  const start = `M ${x1} ${CENTER_Y}`;
  if (x1 === x2) return `${start} V ${bottom}`;

  // Leave the side of a merge, but stay on the branch until the shared parent.
  // Its lane may already have been released if the main parent appeared first.
  const r = TURN_RADIUS;
  const dx = Math.sign(x2 - x1) * r;
  if (joins && (from === to || existingRail)) {
    return `${start} V ${bottom - r} A ${r} ${r} 0 0 ${dx < 0 ? 1 : 0} ${x1 + dx} ${bottom} H ${x2}`;
  }
  const turn = `${start} H ${x2 - dx} A ${r} ${r} 0 0 ${dx > 0 ? 1 : 0} ${x2} ${CENTER_Y + r}`;
  return existingRail ? turn : `${turn} V ${bottom}`;
}

function LaneSegment(props: LaneSegmentProps) {
  return (
    <path
      d={lanePath(props)}
      stroke={getGraphLaneColor(props.color)}
      strokeWidth={STROKE_WIDTH}
      strokeOpacity={0.78}
      strokeLinecap="round"
      vectorEffect="non-scaling-stroke"
      fill="none"
    />
  );
}

// Keep the day in the same local timezone as the date and time in the detail pane.
function localCommitDate(timestamp: string) {
  if (!/^\d{4}-\d{2}-\d{2}T/.test(timestamp)) return null;
  const date = new Date(timestamp);
  if (Number.isNaN(date.valueOf())) return null;
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export interface CommitGraphRowProps {
  readonly commit: GitCommitSummary;
  readonly layout: CommitLaneRowLayout;
  readonly next: CommitLaneRowLayout | undefined;
  readonly columnLaneCount: number;
  readonly selected: boolean;
  readonly tabStop?: boolean;
  readonly onSelect: (hash: string) => void;
}

export function CommitGraphRow({
  commit,
  layout,
  next,
  columnLaneCount,
  selected,
  tabStop = true,
  onSelect,
}: CommitGraphRowProps) {
  const gt = useGT();
  const refs = commit.refs ?? [];
  const date = localCommitDate(commit.timestamp);
  const label = [
    commit.subject,
    commit.shortHash,
    layout.isHead && "HEAD",
    layout.isMerge && gt("Merge commit"),
    ...refs.map((ref) => ref.name),
    commit.authorName,
    date,
  ]
    .filter(Boolean)
    .join(" · ");
  const nodeColor = getGraphLaneColor(layout.colorIndex);
  return (
    <button
      type="button"
      data-slot="git-graph-row"
      data-selected={selected ? "" : undefined}
      data-row-id={commit.hash}
      data-merge={layout.isMerge ? "" : undefined}
      tabIndex={tabStop ? 0 : -1}
      aria-label={label}
      data-list-row=""
      data-head={layout.isHead ? "" : undefined}
      aria-current={selected ? "true" : undefined}
      onClick={() => onSelect(commit.hash)}
    >
      <CommitGraphLanes layout={layout} next={next} columnLaneCount={columnLaneCount} />

      <span data-slot="git-graph-row-content">
        {refs.slice(0, 1).map((ref) => (
          <Tooltip key={`${ref.kind}:${ref.name}`}>
            <TooltipTrigger
              render={
                <span
                  data-slot="git-ref"
                  data-ref-kind={ref.kind}
                  style={{ "--commit-lane-color": nodeColor } as CSSProperties}
                />
              }
            >
              {ref.kind === "tag" ? (
                <Tag size={11} aria-hidden="true" />
              ) : ref.kind === "remote" ? (
                <Globe size={11} aria-hidden="true" />
              ) : (
                <GitBranch size={11} aria-hidden="true" />
              )}
              <span data-slot="git-ref-label">{ref.name}</span>
            </TooltipTrigger>
            <TooltipPopup variant="glass">{refs.map((item) => item.name).join(" · ")}</TooltipPopup>
          </Tooltip>
        ))}
        {refs.length > 1 && <span data-slot="git-ref-overflow">+{refs.length - 1}</span>}
        <span data-slot="git-graph-subject">{commit.subject}</span>
      </span>
      <span data-slot="git-graph-author">{commit.authorName}</span>
      {date && (
        <time data-slot="git-graph-date" dateTime={date}>
          {date}
        </time>
      )}
      <code data-slot="git-graph-sha">{commit.shortHash}</code>
    </button>
  );
}

function CommitGraphLanes({
  layout,
  next,
  columnLaneCount,
}: Pick<CommitGraphRowProps, "layout" | "next" | "columnLaneCount">) {
  const lanes = Math.max(columnLaneCount, layout.laneCount, 1);
  const svgWidth = LANE_ORIGIN_X + (lanes - 1) * LANE_PITCH + 9;
  return (
    <svg
      width={svgWidth}
      height={ROW_HEIGHT}
      viewBox={`0 0 ${svgWidth} ${ROW_HEIGHT}`}
      aria-hidden="true"
      data-slot="git-graph-svg"
    >
      {layout.passThrough.map((rail) => (
        <LaneSegment
          key={`pass:${rail.fromLane}`}
          from={rail.fromLane}
          to={rail.toLane}
          next={next}
          color={rail.colorIndex}
        />
      ))}
      {layout.outgoingToBottom.map((edge) => (
        <LaneSegment
          key={`out:${edge.lane}`}
          from={layout.laneIndex}
          to={edge.lane}
          existingRail={layout.passThrough.some((rail) => rail.toLane === edge.lane)}
          next={next}
          color={edge.colorIndex}
        />
      ))}

      <CommitNode layout={layout} />
    </svg>
  );
}

function CommitNode({ layout }: Pick<CommitGraphRowProps, "layout">) {
  const cx = laneX(layout.laneIndex);
  const nodeColor = getGraphLaneColor(layout.colorIndex);

  return layout.isHead ? (
    <>
      <circle
        cx={cx}
        cy={CENTER_Y}
        r={4.5}
        fill="var(--ex-surface)"
        stroke="var(--ex-accent)"
        strokeWidth={1.35}
      />
      <circle cx={cx} cy={CENTER_Y} r={2} fill="var(--ex-accent)" />
    </>
  ) : layout.isMerge ? (
    <circle
      cx={cx}
      cy={CENTER_Y}
      r={3.5}
      fill="var(--ex-surface)"
      stroke={nodeColor}
      strokeWidth={1.45}
    />
  ) : (
    <circle
      cx={cx}
      cy={CENTER_Y}
      r={3.1}
      fill={nodeColor}
      stroke="var(--ex-surface)"
      strokeWidth={1.25}
    />
  );
}

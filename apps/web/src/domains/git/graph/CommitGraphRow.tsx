import type { CSSProperties } from "react";

import { Tag } from "~/ui/icons";
import type { GitCommitSummary } from "../workbench/gitWorkbenchTypes";
import { getGraphLaneColor, type CommitLaneRowLayout } from "./commitLanes";

const ROW_HEIGHT = 28;
const CENTER_Y = 14;
const LANE_PITCH = 14;
const LANE_ORIGIN_X = 9;
const STROKE_WIDTH = 2;

function laneX(lane: number): number {
  return LANE_ORIGIN_X + lane * LANE_PITCH;
}

interface LaneSegmentProps {
  readonly from: number;
  readonly to: number;
  readonly top: number;
  readonly bottom: number;
  readonly color: number;
}

function LaneSegment({ from, to, top, bottom, color }: LaneSegmentProps) {
  const x1 = laneX(from);
  const x2 = laneX(to);
  const mid = (top + bottom) / 2;
  return (
    <path
      d={
        from === to
          ? `M ${x1} ${top} V ${bottom}`
          : `M ${x1} ${top} C ${x1} ${mid}, ${x2} ${mid}, ${x2} ${bottom}`
      }
      stroke={getGraphLaneColor(color)}
      strokeWidth={STROKE_WIDTH}
      strokeLinecap="butt"
      vectorEffect="non-scaling-stroke"
      fill="none"
    />
  );
}

export interface CommitGraphRowProps {
  readonly commit: GitCommitSummary;
  readonly layout: CommitLaneRowLayout;
  readonly columnLaneCount: number;
  readonly selected: boolean;
  readonly onSelect: (hash: string) => void;
}

export function CommitGraphRow({
  commit,
  layout,
  columnLaneCount,
  selected,
  onSelect,
}: CommitGraphRowProps) {
  const refs = commit.refs ?? [];
  const nodeColor = getGraphLaneColor(layout.colorIndex);
  return (
    <button
      type="button"
      data-slot="git-graph-row"
      data-selected={selected ? "" : undefined}
      data-row-id={commit.hash}
      data-list-row=""
      data-head={layout.isHead ? "" : undefined}
      aria-current={selected ? "true" : undefined}
      onClick={() => onSelect(commit.hash)}
    >
      <CommitGraphLanes layout={layout} columnLaneCount={columnLaneCount} />

      <span data-slot="git-graph-row-content">
        {refs.map((ref) => (
          <span
            key={`${ref.kind}:${ref.name}`}
            data-slot="git-ref-pill"
            data-ref-kind={ref.kind}
            style={{ "--commit-lane-color": nodeColor } as CSSProperties}
          >
            {ref.kind === "tag" ? <Tag size={10} aria-hidden="true" /> : null}
            <span data-slot="git-ref-pill-label">{ref.name}</span>
          </span>
        ))}
        <span data-slot="git-graph-subject">{commit.subject}</span>
      </span>
    </button>
  );
}

function CommitGraphLanes({
  layout,
  columnLaneCount,
}: Pick<CommitGraphRowProps, "layout" | "columnLaneCount">) {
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
          top={0}
          bottom={ROW_HEIGHT}
          color={rail.colorIndex}
        />
      ))}
      {layout.incomingFromTop.map((edge) => (
        <LaneSegment
          key={`in:${edge.lane}`}
          from={edge.lane}
          to={layout.laneIndex}
          top={0}
          bottom={CENTER_Y}
          color={edge.colorIndex}
        />
      ))}
      {layout.outgoingToBottom.map((edge) => (
        <LaneSegment
          key={`out:${edge.lane}`}
          from={layout.laneIndex}
          to={edge.lane}
          top={CENTER_Y}
          bottom={ROW_HEIGHT}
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
        strokeWidth={1.75}
      />
      <circle cx={cx} cy={CENTER_Y} r={2} fill="var(--ex-accent)" />
    </>
  ) : layout.isMerge ? (
    <>
      <circle
        cx={cx}
        cy={CENTER_Y}
        r={4}
        fill="var(--ex-surface)"
        stroke={nodeColor}
        strokeWidth={1.6}
      />
      <circle cx={cx} cy={CENTER_Y} r={1.5} fill={nodeColor} />
    </>
  ) : (
    <circle
      cx={cx}
      cy={CENTER_Y}
      r={3.5}
      fill={nodeColor}
      stroke="var(--ex-surface)"
      strokeWidth={1.25}
    />
  );
}

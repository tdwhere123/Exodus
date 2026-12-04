import "./branch-rail.css";

import { useGT } from "gt-react";
import { AnimatePresence } from "motion/react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";

import { observeResize } from "~/ui/dom/observeResize";

import { markdownPlainText } from "../rail-core/timelineMinimapItems";
import { forwardWheelToTimeline } from "../rail-core/timelineMinimapWheel";
import { resolveTimelineMinimapCurrentRowIndex } from "../rail-core/timelineScrollGeometry";
import { BranchRailPreviewCard } from "./BranchRailPreviewCard";
import {
  type BranchRailLink,
  resolveBranchRailLayout,
  resolveBranchRailProximity,
  resolveBranchRailScrollOffset,
} from "./branchRailGeometry";

export type BranchRailRole = "user" | "assistant";

/** One human or assistant message on the conversation tree; the rail's only node kind. */
export interface BranchRailTurn extends BranchRailLink {
  readonly kind: "turn";
  readonly role: BranchRailRole;
  /** Markdown source, previewed as one plain line. */
  readonly markdown: string;
  readonly authorLabel: string;
  readonly timestamp: string;
  readonly branchLabel?: string | undefined;
  readonly landmark?: { readonly kind: "chapter" | "segment"; readonly label: string };
}

/** Hosts may pass their whole row stream; workers, tools and notices never reach the rail. */
export type BranchRailSourceItem = BranchRailTurn | { readonly kind: string; readonly id: string };

export interface BranchRailVisibleRange {
  readonly start: number;
  readonly end: number;
}

export interface SmartBranchRailProps {
  readonly items: readonly BranchRailSourceItem[];
  readonly activeBranchId: string;
  /** Active-path indices currently inside the timeline viewport. */
  readonly visibleRange: BranchRailVisibleRange | null;
  readonly onSelectTurn: (turn: BranchRailTurn) => void;
  readonly timelineRef?: RefObject<HTMLElement | null> | undefined;
  /** Container whose width decides visibility; defaults to the rail's parent. */
  readonly hostRef?: RefObject<HTMLElement | null> | undefined;
  readonly className?: string | undefined;
}

const HIDE_BELOW_HOST_WIDTH = 560;
const INSET_X = 12;
const INSET_Y = 40;
const LANE_GAP = 15;
const EXCERPT_LIMIT = 220;

function isBranchRailTurn(item: BranchRailSourceItem): item is BranchRailTurn {
  return (
    item.kind === "turn" && "role" in item && (item.role === "user" || item.role === "assistant")
  );
}

export function SmartBranchRail({
  items,
  activeBranchId,
  visibleRange,
  onSelectTurn,
  timelineRef,
  hostRef,
  className,
}: SmartBranchRailProps) {
  const gt = useGT();
  const rootRef = useRef<HTMLElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const pointerFrame = useRef({
    frame: 0,
    clientX: null as number | null,
    clientY: null as number | null,
  });
  const [hostWidth, setHostWidth] = useState<number | null>(null);
  const [viewportHeight, setViewportHeight] = useState(0);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [rovingId, setRovingId] = useState<string | null>(null);
  const [scrubbing, setScrubbing] = useState(false);

  const turns = items.filter(isBranchRailTurn);
  const excerpts = new Map(
    turns.map((turn) => [turn.id, markdownPlainText(turn.markdown).slice(0, EXCERPT_LIMIT)]),
  );
  const layout = resolveBranchRailLayout({
    turns,
    activeBranchId,
    metrics: { viewportHeight, laneGap: LANE_GAP, insetX: INSET_X, insetY: INSET_Y },
  });
  const currentIndex = resolveTimelineMinimapCurrentRowIndex({
    visibleStart: visibleRange?.start,
    visibleEnd: visibleRange?.end,
    rowIndices: layout.activePath.map((_, index) => index),
  });
  const currentNode = layout.nodes.find(
    (node) => node.pathIndex !== null && node.pathIndex === currentIndex,
  );
  const windowNodes = visibleRange
    ? layout.nodes.filter(
        (node) =>
          node.pathIndex !== null &&
          node.pathIndex >= visibleRange.start &&
          node.pathIndex <= visibleRange.end,
      )
    : [];
  const windowTop = Math.min(...windowNodes.map((node) => node.y));
  const windowBottom = Math.max(...windowNodes.map((node) => node.y));
  const offset = resolveBranchRailScrollOffset({
    contentHeight: layout.height,
    viewportHeight,
    focusY: currentNode?.y ?? null,
  });
  const orderedNodes = layout.nodes.toSorted(
    (left, right) => left.depth - right.depth || left.lane - right.lane,
  );
  const tabStopId =
    (rovingId && excerpts.has(rovingId) ? rovingId : null) ??
    currentNode?.turn.id ??
    layout.activePath.at(-1)?.id ??
    null;
  const previewNode = layout.nodes.find((node) => node.turn.id === previewId);
  const hidden = hostWidth !== null && hostWidth < HIDE_BELOW_HOST_WIDTH;

  // A passive effect: an ancestor's host ref attaches only after this child's layout effects run.
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- mirrors the host container width so the rail hides below its reading floor
  useEffect(() => {
    const host = hostRef?.current ?? rootRef.current?.parentElement;
    if (!host) return;
    setHostWidth(host.clientWidth);
    return observeResize(host, () => setHostWidth(host.clientWidth));
  }, [hostRef]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- tracks the viewport height that sizes row spacing
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    setViewportHeight(viewport.clientHeight);
    return observeResize(viewport, () => setViewportHeight(viewport.clientHeight));
  }, []);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- a non-passive DOM wheel listener hands scroll gestures to the timeline
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const onWheel = (event: WheelEvent) => {
      const timeline = timelineRef?.current;
      if (timeline) forwardWheelToTimeline(event, timeline);
    };
    root.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      root.removeEventListener("wheel", onWheel);
      if (pointerFrame.current.frame !== 0) {
        cancelAnimationFrame(pointerFrame.current.frame);
        pointerFrame.current.frame = 0;
      }
    };
  }, [timelineRef]);

  const writeProximity = () => {
    pointerFrame.current.frame = 0;
    const content = contentRef.current;
    if (!content) return;
    const { clientX, clientY } = pointerFrame.current;
    const { left, top } = content.getBoundingClientRect();
    for (const element of content.querySelectorAll<HTMLElement>("[data-branch-node]")) {
      const x = Number(element.dataset.x);
      const y = Number(element.dataset.y);
      const proximity =
        clientX === null || clientY === null
          ? 0
          : resolveBranchRailProximity(Math.hypot((clientX - left - x) * 1.8, clientY - top - y));
      element.style.setProperty("--ex-node-k", proximity.toFixed(3));
    }
  };

  const trackPointer = (clientX: number | null, clientY: number | null) => {
    const isActive = clientX !== null && clientY !== null;
    if (scrubbing !== isActive) setScrubbing(isActive);
    pointerFrame.current.clientX = clientX;
    pointerFrame.current.clientY = clientY;
    if (pointerFrame.current.frame === 0) {
      pointerFrame.current.frame = requestAnimationFrame(writeProximity);
    }
  };

  const focusNode = (turnId: string | undefined) => {
    if (!turnId) return;
    setRovingId(turnId);
    rootRef.current
      ?.querySelector<HTMLElement>(`[data-branch-node][data-turn-id="${CSS.escape(turnId)}"]`)
      ?.focus();
  };

  const onNodeKeyDown = (event: KeyboardEvent<HTMLButtonElement>, turnId: string) => {
    const index = orderedNodes.findIndex((node) => node.turn.id === turnId);
    const target =
      event.key === "ArrowDown"
        ? orderedNodes[index + 1]
        : event.key === "ArrowUp"
          ? orderedNodes[index - 1]
          : event.key === "Home"
            ? orderedNodes[0]
            : event.key === "End"
              ? orderedNodes.at(-1)
              : undefined;
    if (!target) return;
    event.preventDefault();
    focusNode(target.turn.id);
  };

  return (
    <nav
      ref={rootRef}
      aria-label={gt("Conversation branches")}
      hidden={hidden}
      className={className}
      data-branch-rail=""
      data-scrubbing={scrubbing ? "true" : undefined}
      data-slot="smart-branch-rail"
      style={{ width: layout.width }}
    >
      <div
        ref={viewportRef}
        data-branch-part="rail-viewport"
        onPointerMove={(event) => trackPointer(event.clientX, event.clientY)}
        onPointerLeave={() => trackPointer(null, null)}
      >
        <div
          ref={contentRef}
          data-branch-part="rail-content"
          style={{ height: layout.height, transform: `translate3d(0, ${-offset}px, 0)` }}
        >
          {windowNodes.length > 0 ? (
            <span
              aria-hidden
              data-branch-part="rail-window"
              style={{
                height: windowBottom - windowTop + 16,
                transform: `translate3d(0, ${windowTop - 8}px, 0)`,
              }}
            />
          ) : null}
          <svg
            aria-hidden
            data-branch-part="rail-edges"
            width={layout.width}
            height={layout.height}
          >
            <g data-branch-part="rail-paths">
              {layout.edges.map((edge) => (
                <path
                  key={edge.id}
                  d={edge.d}
                  pathLength={1}
                  data-lit={edge.lit || undefined}
                  data-fork={edge.fork || undefined}
                />
              ))}
            </g>
            {layout.nodes.map(({ turn, x, y }) =>
              turn.landmark ? (
                <g key={turn.id} data-branch-landmark={turn.landmark.kind}>
                  <line x1={x + 5} x2={x + 8} y1={y} y2={y} />
                  {turn.landmark.kind === "chapter" && <circle cx={x + 10} cy={y} r={0.8} />}
                </g>
              ) : null,
            )}
          </svg>
          {layout.nodes.map(({ turn, x, y, lit }) => {
            const current = currentNode?.turn.id === turn.id;
            return (
              <button
                key={turn.id}
                type="button"
                data-branch-node=""
                data-turn-id={turn.id}
                data-role={turn.role}
                data-x={x}
                data-y={y}
                data-lit={lit || undefined}
                data-current={current || undefined}
                aria-current={current ? "location" : undefined}
                aria-description={turn.landmark?.label}
                aria-label={gt("{author} at {time}: {excerpt}", {
                  author: turn.authorLabel,
                  time: turn.timestamp,
                  excerpt: excerpts.get(turn.id) ?? "",
                })}
                tabIndex={turn.id === tabStopId ? 0 : -1}
                style={{ left: x, top: y }}
                onPointerEnter={() => setPreviewId(turn.id)}
                onPointerLeave={() => setPreviewId((open) => (open === turn.id ? null : open))}
                onFocus={() => {
                  setRovingId(turn.id);
                  setPreviewId(turn.id);
                }}
                onBlur={() => setPreviewId((open) => (open === turn.id ? null : open))}
                onClick={() => onSelectTurn(turn)}
                onKeyDown={(event) => onNodeKeyDown(event, turn.id)}
              >
                <span data-branch-dot="" />
              </button>
            );
          })}
        </div>
      </div>
      <AnimatePresence>
        {previewNode ? (
          <BranchRailPreviewCard
            key="branch-rail-preview"
            role={previewNode.turn.role}
            authorLabel={previewNode.turn.authorLabel}
            excerpt={excerpts.get(previewNode.turn.id) ?? ""}
            timestamp={previewNode.turn.timestamp}
            branchLabel={previewNode.turn.branchLabel}
            landmarkLabel={previewNode.turn.landmark?.label}
            top={previewNode.y - offset}
          />
        ) : null}
      </AnimatePresence>
    </nav>
  );
}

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
import {
  Popover,
  PopoverPopup,
  PopoverTitle,
  PopoverTrigger,
  PopoverClose,
} from "~/ui/overlays/popover";
import { Button } from "~/ui/primitives/button";

import { markdownPlainText } from "../rail-core/timelineMinimapItems";
import { forwardWheelToTimeline } from "../rail-core/timelineMinimapWheel";
import { resolveTimelineMinimapCurrentRowIndex } from "../rail-core/timelineScrollGeometry";
import { BranchRailPreviewCard } from "./BranchRailPreviewCard";
import {
  type BranchRailLink,
  resolveBranchRailLayout,
  resolveBranchRailProximity,
  resolveBranchRailWindow,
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
  readonly hidden?: boolean;
  readonly hasEarlier?: boolean;
  readonly hasLater?: boolean;
  readonly className?: string | undefined;
}

const HIDE_BELOW_HOST_WIDTH = 560;
const INSET_X = 12;
const INSET_Y = 12;
const LANE_GAP = 15;
const EXCERPT_LIMIT = 220;

function isBranchRailTurn(item: BranchRailSourceItem): item is BranchRailTurn {
  return (
    item.kind === "turn" && "role" in item && (item.role === "user" || item.role === "assistant")
  );
}

// Sibling shortcuts share a cut point. Never collapse an active path or a subtree.
function groupForkShortcuts(turns: BranchRailTurn[], activeBranchId: string) {
  const parents = new Set(turns.map((turn) => turn.parentId));
  const siblings = new Map<string | null, BranchRailTurn[]>();
  for (const turn of turns) {
    if (turn.branchLabel === undefined || turn.branchId === activeBranchId || parents.has(turn.id))
      continue;
    const list = siblings.get(turn.parentId);
    if (list) list.push(turn);
    else siblings.set(turn.parentId, [turn]);
  }
  const groups = new Map<string, BranchRailTurn[]>();
  const grouped = new Set<string>();
  for (const branches of siblings.values()) {
    if (branches.length <= 2) continue;
    groups.set(branches[0]!.id, branches);
    for (const branch of branches.slice(1)) grouped.add(branch.id);
  }
  return { turns: turns.filter((turn) => !grouped.has(turn.id)), groups };
}

export function SmartBranchRail({
  items,
  activeBranchId,
  visibleRange,
  onSelectTurn,
  timelineRef,
  hostRef,
  hidden: hiddenByHost,
  hasEarlier = false,
  hasLater = false,
  className,
}: SmartBranchRailProps) {
  const gt = useGT();
  const rootRef = useRef<HTMLElement>(null);
  const pendingFocus = useRef<string | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const pointerFrame = useRef({
    frame: 0,
    clientX: null as number | null,
    clientY: null as number | null,
  });
  const [hostWidth, setHostWidth] = useState<number | null>(null);
  const [viewportHeight, setViewportHeight] = useState(224);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [keyboardId, setKeyboardId] = useState<string | null>(null);
  const [scrubbing, setScrubbing] = useState(false);

  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const { turns, groups } = groupForkShortcuts(items.filter(isBranchRailTurn), activeBranchId);
  const layout = resolveBranchRailLayout({
    turns,
    activeBranchId,
    metrics: { laneGap: LANE_GAP, insetX: INSET_X, insetY: INSET_Y },
  });
  const currentIndex = resolveTimelineMinimapCurrentRowIndex({
    visibleStart: visibleRange?.start,
    visibleEnd: visibleRange?.end,
    rowIndices: layout.activePath.map((_, index) => index),
  });
  const currentNode = layout.nodes.find(
    (node) => node.pathIndex !== null && node.pathIndex === currentIndex,
  );
  const orderedNodes = layout.nodes.toSorted(
    (left, right) => left.depth - right.depth || left.lane - right.lane,
  );
  const focused =
    keyboardId === null ? undefined : orderedNodes.find((node) => node.turn.id === keyboardId);
  const center = focused ?? currentNode ?? orderedNodes.at(-1);
  const slice = resolveBranchRailWindow(layout, viewportHeight, center?.depth ?? 0);
  const restStart = Math.max(slice.start, Math.min((center?.depth ?? 0) - 1, slice.end - 2));
  const visibleAtRest = (depth: number, lane: number) =>
    lane !== 0 || (depth >= restStart && depth <= restStart + 2);
  const fadeStart = (slice.start > 0 || hasEarlier) && slice.start !== focused?.depth;
  const fadeEnd = (slice.end < layout.maxDepth || hasLater) && slice.end !== focused?.depth;
  const excerpts = new Map(
    slice.nodes.map(({ turn }) => [
      turn.id,
      markdownPlainText(turn.markdown).slice(0, EXCERPT_LIMIT),
    ]),
  );
  const previewNode = slice.nodes.find((node) => node.turn.id === previewId);
  const hidden =
    turns.length === 0 ||
    (hiddenByHost ?? (hostWidth !== null && hostWidth < HIDE_BELOW_HOST_WIDTH));
  // A loaded history window can replace a focused bucket without firing blur.
  if (keyboardId !== null && (hidden || !focused)) setKeyboardId(null);
  if (previewId !== null && (hidden || !previewNode)) setPreviewId(null);
  if (
    openGroup &&
    (hidden || !groups.has(openGroup) || !slice.nodes.some((node) => node.turn.id === openGroup))
  )
    setOpenGroup(null);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- off-window destinations mount only after the keyboard moves the slice
  useLayoutEffect(() => {
    const id = keyboardId;
    if (!id || pendingFocus.current !== id) return;
    const target = rootRef.current?.querySelector<HTMLElement>(
      `[data-turn-id="${CSS.escape(id)}"]`,
    );
    target?.focus({ preventScroll: true });
    pendingFocus.current = null;
  }, [keyboardId]);

  // A passive effect: an ancestor's host ref attaches only after this child's layout effects run.
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- mirrors the host container width so the rail hides below its reading floor
  useEffect(() => {
    if (hiddenByHost !== undefined) return;
    const host = hostRef?.current ?? rootRef.current?.parentElement;
    if (!host) return;
    setHostWidth(host.clientWidth);
    return observeResize(host, () => setHostWidth(host.clientWidth));
  }, [hostRef, hiddenByHost]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- tracks the viewport height that sizes row spacing
  useLayoutEffect(() => {
    const viewport = rootRef.current;
    if (!viewport) return;
    setViewportHeight(viewport.clientHeight);
    return observeResize(viewport, () => setViewportHeight(viewport.clientHeight));
  }, []);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- a non-passive DOM wheel listener hands scroll gestures to the timeline
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const onWheel = (event: WheelEvent) => {
      const host = timelineRef?.current;
      const timeline =
        host?.querySelector<HTMLElement>('[data-slot="conversation-timeline-list"]') ?? host;
      if (timeline) forwardWheelToTimeline(event, timeline);
    };
    const host = timelineRef?.current;
    const releaseFocus = (event: WheelEvent) => {
      if (event.ctrlKey || !event.deltaY) return;
      const active = document.activeElement;
      if (active instanceof HTMLElement && root.contains(active)) active.blur();
    };
    host?.addEventListener("wheel", releaseFocus, { capture: true, passive: true });
    root.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      host?.removeEventListener("wheel", releaseFocus, true);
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
    if (target.turn.id === turnId) return;
    pendingFocus.current = target.turn.id;
    setKeyboardId(target.turn.id);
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
        style={{ height: slice.height }}
        data-fade-start={fadeStart || undefined}
        data-fade-end={fadeEnd || undefined}
        data-branch-part="rail-viewport"
        onPointerMove={(event) => trackPointer(event.clientX, event.clientY)}
        onPointerLeave={() => trackPointer(null, null)}
      >
        <div
          ref={contentRef}
          data-branch-part="rail-content"
          style={{ transform: `translateY(${-slice.offset}px)` }}
        >
          <svg
            aria-hidden
            data-branch-part="rail-edges"
            width={layout.width}
            height={layout.height}
          >
            <g data-branch-part="rail-paths">
              {slice.edges.map((edge) => (
                <path
                  key={edge.id}
                  d={edge.d}
                  data-lit={edge.lit || undefined}
                  data-fork={edge.fork || undefined}
                />
              ))}
            </g>
            {slice.nodes.map(({ turn, x, y, depth, lane }) =>
              turn.landmark ? (
                <g
                  key={turn.id}
                  data-branch-landmark={turn.landmark.kind}
                  data-reveal={!visibleAtRest(depth, lane) || undefined}
                >
                  <line x1={x + 5} x2={x + 8} y1={y} y2={y} />
                  {turn.landmark.kind === "chapter" && <circle cx={x + 10} cy={y} r={0.8} />}
                </g>
              ) : null,
            )}
          </svg>
          {slice.nodes.map(({ turn, x, y, lit, depth, lane }) => {
            const current = currentNode?.turn.id === turn.id;
            const branches = groups.get(turn.id);
            const label =
              branches && gt("Choose from {count} branches", { count: branches.length });
            const node = (
              <button
                key={turn.id}
                type="button"
                data-branch-node=""
                data-fork-node={lane !== 0 || undefined}
                data-grouped={branches ? true : undefined}
                data-reveal={(!current && !visibleAtRest(depth, lane)) || undefined}
                data-turn-id={turn.id}
                data-role={turn.role}
                data-x={x}
                data-y={y}
                data-lit={lit || undefined}
                data-current={current || undefined}
                aria-current={current ? "location" : undefined}
                aria-description={turn.landmark?.label}
                aria-label={
                  label ??
                  gt("{author} at {time}: {excerpt}", {
                    author: turn.authorLabel,
                    time: turn.timestamp,
                    excerpt: excerpts.get(turn.id) ?? "",
                  })
                }
                tabIndex={turn.id === center?.turn.id ? 0 : -1}
                style={{ left: x, top: y }}
                onPointerEnter={() => setPreviewId(turn.id)}
                onPointerLeave={() => setPreviewId((open) => (open === turn.id ? null : open))}
                onFocus={(event) => {
                  if (event.currentTarget.matches(":focus-visible")) setKeyboardId(turn.id);
                  setPreviewId(turn.id);
                }}
                onBlur={() => {
                  if (!pendingFocus.current && !openGroup) setKeyboardId(null);
                  setPreviewId((open) => (open === turn.id ? null : open));
                }}
                onClick={
                  branches
                    ? undefined
                    : () => {
                        setPreviewId(null);
                        onSelectTurn(turn);
                      }
                }
                onKeyDown={(event) => onNodeKeyDown(event, turn.id)}
              >
                <span data-branch-dot="" />
              </button>
            );
            if (!branches) return node;
            return (
              <Popover
                key={turn.id}
                open={openGroup === turn.id}
                onOpenChange={(open, details) => {
                  setOpenGroup(open ? turn.id : null);
                  if (!open && details.reason !== "escape-key") setKeyboardId(null);
                }}
              >
                <PopoverTrigger render={node}>
                  <span data-branch-dot="" />
                </PopoverTrigger>
                <PopoverPopup side="left" width="md" padding="compact">
                  <PopoverTitle>{label}</PopoverTitle>
                  <div data-branch-part="fork-choices">
                    {branches.map((branch, index) => (
                      <PopoverClose
                        key={branch.id}
                        render={<Button variant="ghost" size="xs" />}
                        onClick={() => onSelectTurn(branch)}
                      >
                        {index + 1}. {branch.branchLabel} {branch.timestamp}
                      </PopoverClose>
                    ))}
                  </div>
                </PopoverPopup>
              </Popover>
            );
          })}
        </div>
      </div>
      <AnimatePresence>
        {previewNode && !groups.has(previewNode.turn.id) ? (
          <BranchRailPreviewCard
            key="branch-rail-preview"
            role={previewNode.turn.role}
            authorLabel={previewNode.turn.authorLabel}
            excerpt={excerpts.get(previewNode.turn.id) ?? ""}
            timestamp={previewNode.turn.timestamp}
            branchLabel={previewNode.turn.branchLabel}
            landmarkLabel={previewNode.turn.landmark?.label}
            top={(viewportHeight - slice.height) / 2 + previewNode.y - slice.offset}
          />
        ) : null}
      </AnimatePresence>
    </nav>
  );
}

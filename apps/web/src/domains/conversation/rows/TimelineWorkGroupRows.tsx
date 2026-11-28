import {
  liveThoughtLine,
  resolveWorkGroupScrollAnchor,
} from "@exodus/client-runtime/execution/work-log";
import type { ToolActivityIcon } from "@exodus/contracts/execution";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { TimestampFormat } from "@exodus/contracts/host/settings";
import type { WorktreeSetupSnapshot } from "@exodus/contracts/workspace";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { T, useGT, useMessages } from "gt-react";
import { memo, use, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { observeResize } from "~/lib/observeResize";
import { tickTextContent } from "~/lib/tickTextContent";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { workEntryDisplayIndicatesToolFailure, type WorkLogEntry } from "~/session-logic";
import { cn } from "~/ui/cn";
import { ArrowsInSimple, X } from "~/ui/icons";
import { getVirtualizedScrollFadeStyle } from "~/ui/layout/scroll-area";
import { Spinner } from "~/ui/layout/spinner";
import { Popover, PopoverPopup, PopoverTrigger } from "~/ui/overlays/popover";
import { Button } from "~/ui/primitives/button";

import ChatMarkdown from "../markdown/blocks/ChatMarkdown";
import {
  resolveWorkGroupScrollIndex,
  shouldFollowWorkGroupAppend,
} from "../rail-core/timelineScrollGeometry";
import { ReasoningTraceContent, SimpleWorkEntryRow } from "./TimelineWorkEntryRow";
import {
  liveWorkEntryLabel,
  THOUGHT_PREVIEW_SOURCE_MAX_LENGTH,
  thoughtPreviewMarkdown,
  toolGroupSummaryIconName,
  workEntryIconName,
  workEntryIsVisibleInGroup,
} from "./TimelineWorkEntryRow.logic";
import { formatWorkingTimerNow } from "./TimelineWorkGroupRows.logic";
import { WorkLogButton, WorkLogList, WorkLogRow } from "./WorkLog";
import {
  ActivityShimmerOverlay,
  DEFAULT_WORK_ROWS_ACTIVITY,
  type ConversationThinkingRow,
  type ConversationWorkGroupRow,
  type ConversationWorkingRow,
  type ConversationWorkLiveRow,
  type ConversationWorkToggleRow,
  type WorkEntryIconName,
  type WorkGroupViewedImage,
  WorkGroupViewContext,
  WorkRowsActivityContext,
  WorkRowsHostContext,
  WorkRowTimestamp,
  failedToolIconClassName,
  renderWorkEntryGlyph,
  toolIconAcceptsTint,
} from "./workRowContext";

export const WorkGroupSection = memo(function WorkGroupSection({
  anchorKey,
  disclosureAnchorKey = anchorKey,
  groupedEntries,
  isExpandedToolGroup,
  displayLabel,
}: {
  readonly anchorKey: string;
  readonly disclosureAnchorKey?: string;
  readonly groupedEntries: ConversationWorkGroupRow["groupedEntries"];
  readonly isExpandedToolGroup: boolean;
  readonly displayLabel?: string | undefined;
}) {
  const ctx = use(WorkRowsHostContext);
  const gt = useGT();
  const nonEmptyEntries = groupedEntries.filter((entry) => {
    const item = entry.projectedItem?.item;
    return (
      (item?.type === "approval_request" && ctx?.hasPendingApproval?.(item.requestId)) ||
      workEntryIsVisibleInGroup(entry, isExpandedToolGroup)
    );
  });

  if (nonEmptyEntries.length === 0) return null;
  if (isExpandedToolGroup && nonEmptyEntries.every((entry) => entry.itemType === "reasoning")) {
    return <ReasoningTraceContent entries={nonEmptyEntries} />;
  }
  if (isExpandedToolGroup) {
    const key = `${ctx?.routeThreadKey ?? "standalone"}:${anchorKey}`;
    if (ctx?.renderViewedImagesScope) {
      return ctx.renderViewedImagesScope({
        groupedEntries,
        children: (viewedImages) => (
          <ExpandedWorkGroupEntries
            key={key}
            anchorKey={anchorKey}
            disclosureAnchorKey={disclosureAnchorKey}
            entries={nonEmptyEntries}
            viewedImages={viewedImages}
          />
        ),
      });
    }
    return (
      <ExpandedWorkGroupEntries
        key={key}
        anchorKey={anchorKey}
        disclosureAnchorKey={disclosureAnchorKey}
        entries={nonEmptyEntries}
        viewedImages={[]}
      />
    );
  }

  return (
    <section aria-label={gt("Activity")}>
      {nonEmptyEntries.map((workEntry) => (
        <SimpleWorkEntryRow
          key={workEntry.id}
          workEntry={workEntry}
          workspaceRoot={ctx?.workspaceRoot}
          displayLabel={displayLabel}
          onToggleEntry={(collapsed) =>
            ctx?.onToggleWorkEntry(disclosureAnchorKey, collapsed, workEntry.id)
          }
          onContentReady={() => ctx?.onWorkEntryContentReady?.(disclosureAnchorKey, workEntry.id)}
        />
      ))}
    </section>
  );
});

function WorkingTimer({
  createdAt,
  environmentId,
}: {
  readonly createdAt: string;
  readonly environmentId: EnvironmentId;
}) {
  return (
    <span
      ref={tickTextContent(() => formatWorkingTimerNow(createdAt, environmentId), true)}
      className="tabular-nums"
    />
  );
}

const COMPACT_WORK_ENTRY_HEIGHT = 24;

function ExpandedWorkGroupEntries({
  anchorKey,
  disclosureAnchorKey,
  entries,
  viewedImages,
}: {
  readonly anchorKey: string;
  readonly disclosureAnchorKey: string;
  readonly entries: WorkLogEntry[];
  readonly viewedImages: ReadonlyArray<WorkGroupViewedImage>;
}) {
  const ctx = use(WorkRowsHostContext);
  const gt = useGT();
  const [fallbackState] = useState(() => ({
    scrollPositions: new Map(),
    expandedEntries: new Set<string>(),
  }));
  const viewState = ctx?.workGroupViewState ?? fallbackState;
  const workspaceRoot = ctx?.workspaceRoot;
  const [initialScrollIndex] = useState(() =>
    resolveWorkGroupScrollIndex(entries, viewState.scrollPositions.get(anchorKey)),
  );
  const [restoringPosition, setRestoringPosition] = useState(initialScrollIndex !== undefined);
  const listRef = useRef<LegendListRef>(null);
  const [expandedContentHeight, setExpandedContentHeight] = useState(0);
  const [fades, setFades] = useState({ top: false, bottom: false, viewportHeight: 0 });
  const [appendState, setAppendState] = useState({ entries, follow: false });
  if (appendState.entries !== entries) {
    setAppendState({
      entries,
      follow:
        fades.viewportHeight > 0 &&
        shouldFollowWorkGroupAppend(appendState.entries, entries, fades.bottom ? Infinity : 0),
    });
  }

  const groupView = {
    state: viewState,
    viewedImages,
    onToggleEntry: (collapsed: boolean, entryId: string) =>
      ctx?.onToggleWorkEntry(disclosureAnchorKey, collapsed, entryId),
    onContentReady: (entryId: string) =>
      ctx?.onWorkEntryContentReady?.(disclosureAnchorKey, entryId),
  };
  const updateScrollFades = () => {
    const element = listRef.current?.getScrollableNode();
    if (!element) return;
    const distanceFromEnd = element.scrollHeight - element.clientHeight - element.scrollTop;
    const viewportHeight = element.clientHeight;
    const top = element.scrollTop > 1;
    const bottom = distanceFromEnd > 1;
    setFades((previous) =>
      previous.top === top &&
      previous.bottom === bottom &&
      previous.viewportHeight === viewportHeight
        ? previous
        : { top, bottom, viewportHeight },
    );
  };

  const handleScroll = () => {
    const state = listRef.current?.getState();
    const position = state && resolveWorkGroupScrollAnchor(state);
    if (position) {
      viewState.scrollPositions.set(anchorKey, {
        entryId: position.rowId,
        offset: position.offsetWithinRow,
      });
    }
    updateScrollFades();
  };

  const handleLoad = () => {
    const list = listRef.current;
    const element = list?.getScrollableNode();
    if (initialScrollIndex && list && element) {
      const offset = Math.max(
        0,
        Math.min(list.getState().scroll, element.scrollHeight - element.clientHeight),
      );
      if (Math.abs(element.scrollTop - offset) > 1) {
        void list.scrollToOffset({ offset, animated: false });
      }
    }
    setRestoringPosition(false);
  };

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- observes the list scroller and its content with ResizeObserver to update scroll fades
  useLayoutEffect(() => {
    const element = listRef.current?.getScrollableNode();
    if (!element) return;
    updateScrollFades();
    const content = element.firstElementChild;
    return observeResize(content ? [element, content] : element, updateScrollFades);
  }, [updateScrollFades]);

  const renderEntry = ({ item }: { item: WorkLogEntry }) => (
    <SimpleWorkEntryRow key={item.id} workEntry={item} workspaceRoot={workspaceRoot} />
  );

  const updateExpandedContentHeight = () => {
    const state = listRef.current?.getState();
    let height = 0;
    for (const entryId of viewState.expandedEntries) {
      if (state?.indexByKey(entryId) === undefined) continue;
      height += Math.max(
        0,
        (state.sizes.get(entryId) ?? COMPACT_WORK_ENTRY_HEIGHT) - COMPACT_WORK_ENTRY_HEIGHT,
      );
    }
    setExpandedContentHeight(height);
  };

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- reads expanded row sizes from LegendList's measured state after layout
  useLayoutEffect(updateExpandedContentHeight, [entries, updateExpandedContentHeight]);

  return (
    <WorkGroupViewContext value={groupView}>
      <WorkLogList>
        <LegendList
          ref={listRef}
          data={entries}
          extraData={workspaceRoot}
          keyExtractor={workEntryKey}
          renderItem={renderEntry}
          estimatedItemSize={COMPACT_WORK_ENTRY_HEIGHT}
          drawDistance={240}
          recycleItems
          {...(initialScrollIndex ? { initialScrollIndex } : {})}
          maintainScrollAtEnd={
            appendState.follow ? { animated: false, on: { dataChange: true } } : false
          }
          maintainScrollAtEndThreshold={1 / Math.max(1, fades.viewportHeight)}
          {...(restoringPosition && initialScrollIndex
            ? { alwaysRender: { indices: [initialScrollIndex.index] } }
            : {})}
          maintainVisibleContentPosition
          onLoad={handleLoad}
          onScroll={handleScroll}
          onLayout={updateScrollFades}
          onItemSizeChanged={updateExpandedContentHeight}
          tabIndex={0}
          role="region"
          aria-label={gt("Tool calls")}
          data-tool-group-scroll
          style={{
            maxHeight: `calc(min(18rem, 50dvh) + ${expandedContentHeight}px)`,
            ...getVirtualizedScrollFadeStyle(fades),
          }}
          className="scrollbar-gutter-stable scroll-py-6 overflow-x-hidden rounded-(--ex-radius-control) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--ex-focus-ring)/70"
        />
      </WorkLogList>
    </WorkGroupViewContext>
  );
}

const workEntryKey = (entry: WorkLogEntry) => entry.id;

export function WorkingTimelineRow({ row }: { readonly row: ConversationWorkingRow }) {
  const ctx = use(WorkRowsHostContext);
  const { isCompacting, isPreparingWorktree, backgroundWorktreeSetup } =
    use(WorkRowsActivityContext) ?? DEFAULT_WORK_ROWS_ACTIVITY;
  const compacting = row.compacting === true || isCompacting;
  const shimmer = isPreparingWorktree || compacting;
  const envId = ctx?.activeThreadEnvironmentId;
  const label = isPreparingWorktree ? (
    <T>Setting up worktree…</T>
  ) : compacting ? (
    <CompactingLabel createdAt={row.createdAt} environmentId={envId} />
  ) : row.createdAt && envId ? (
    <T>
      Working for <WorkingTimer createdAt={row.createdAt} environmentId={envId} />
    </T>
  ) : (
    <T>Working...</T>
  );
  return (
    <div className="border-b border-(--ex-border) pb-2 pt-1">
      <div className="flex h-6 min-w-0 items-baseline gap-2 px-1 text-sm leading-relaxed text-(color:--ex-text-muted) tabular-nums">
        <span
          ref={shimmer ? observeVisibleAnimation : undefined}
          className="relative shrink-0 overflow-hidden whitespace-nowrap"
        >
          {label}
          {shimmer ? <ActivityShimmerOverlay>{label}</ActivityShimmerOverlay> : null}
        </span>
        {backgroundWorktreeSetup ? (
          <BackgroundWorktreeSetupChip snapshot={backgroundWorktreeSetup} />
        ) : null}
      </div>
    </div>
  );
}

function BackgroundWorktreeSetupChip({ snapshot }: { readonly snapshot: WorktreeSetupSnapshot }) {
  const ctx = use(WorkRowsHostContext);
  const gt = useGT();
  const terminalId = snapshot.setupScript?.terminalId ?? null;
  const openTerminal = ctx?.onOpenWorktreeSetupTerminal ?? null;
  const onOpenTerminal = openTerminal && terminalId ? () => openTerminal(terminalId) : null;
  const scriptName = snapshot.setupScript?.name ?? gt("Setup script");
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            variant="ghost-muted"
            size="micro"
            className="ml-auto min-w-0 shrink-0"
            aria-label={gt(
              "Background setup is still running: {scriptName}. Show setup progress.",
              { scriptName },
            )}
          />
        }
      >
        <Spinner className="size-3 shrink-0" />
        <span className="truncate">
          <T>Background setup</T>
        </span>
      </PopoverTrigger>
      <PopoverPopup side="bottom" align="end" width="lg" padding="compact">
        {ctx?.renderWorktreeSetupCard ? (
          ctx.renderWorktreeSetupCard({ snapshot, onOpenTerminal })
        ) : (
          <p className="p-2 text-xs text-(color:--ex-text-muted)">{scriptName}</p>
        )}
      </PopoverPopup>
    </Popover>
  );
}

function CompactingLabel({
  createdAt,
  environmentId,
}: {
  readonly createdAt: string | null;
  readonly environmentId: EnvironmentId | undefined;
}) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <ArrowsInSimple aria-hidden className="size-3" />
      {createdAt && environmentId ? (
        <span>
          <T>
            Compacting for <WorkingTimer createdAt={createdAt} environmentId={environmentId} />
          </T>
        </span>
      ) : (
        <T>Compacting…</T>
      )}
    </span>
  );
}

export function ThinkingTimelineRow({ row }: { readonly row: ConversationThinkingRow }) {
  const ctx = use(WorkRowsHostContext);
  const gt = useGT();
  const m = useMessages();
  const { isCompacting, isPreparingWorktree, liveAnswerPreview, providerStartingLabel } =
    use(WorkRowsActivityContext) ?? DEFAULT_WORK_ROWS_ACTIVITY;
  if (isPreparingWorktree || isCompacting) return <WorkLogRow label="" />;
  const live = (ctx?.pendingApprovalCount ?? 0) === 0;
  const activity = (
    <LiveActivityRow
      label={
        (providerStartingLabel === null ? null : m(providerStartingLabel)) ??
        row.label ??
        liveAnswerPreview ??
        gt("Thinking")
      }
      iconName="brain"
      active={live}
      shimmer={live}
    />
  );
  const { groupId } = row;
  if (groupId === undefined) return activity;
  return (
    <button
      type="button"
      className="group/live-work flex min-h-6 w-full max-w-full cursor-pointer items-center rounded-(--ex-radius-control) text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--ex-focus-ring)/70"
      aria-expanded={row.expanded === true}
      onClick={() => ctx?.onToggleWorkGroup(groupId, row.id)}
    >
      {activity}
    </button>
  );
}

function LiveActivityRow({
  label,
  iconName,
  toolIcon,
  failed = false,
  active = false,
  shimmer = false,
}: {
  readonly label: ReactNode;
  readonly iconName?: WorkEntryIconName;
  readonly toolIcon?: ToolActivityIcon | undefined;
  readonly failed?: boolean;
  readonly active?: boolean;
  readonly shimmer?: boolean;
}) {
  const animated = active && !failed;
  const showShimmer = animated && shimmer;
  return (
    <div
      ref={animated ? observeVisibleAnimation : undefined}
      className="relative min-h-6 w-fit max-w-full min-w-0 overflow-hidden rounded-(--ex-radius-control) text-sm leading-relaxed"
    >
      <LiveActivityContent
        label={label}
        iconName={iconName}
        toolIcon={toolIcon}
        failed={failed}
        announceFailure={failed}
        active={animated && !shimmer}
      />
      {showShimmer ? (
        <ActivityShimmerOverlay>
          <LiveActivityContent label={label} iconName={iconName} toolIcon={toolIcon} highlighted />
        </ActivityShimmerOverlay>
      ) : null}
    </div>
  );
}

function LiveActivityContent({
  label,
  iconName,
  toolIcon,
  failed = false,
  announceFailure = false,
  active = false,
  highlighted = false,
}: {
  readonly label: ReactNode;
  readonly iconName: WorkEntryIconName | undefined;
  readonly toolIcon?: ToolActivityIcon | undefined;
  readonly failed?: boolean;
  readonly announceFailure?: boolean;
  readonly active?: boolean;
  readonly highlighted?: boolean;
}) {
  const ctx = use(WorkRowsHostContext);
  const gt = useGT();
  const showTrailingFailureMark =
    failed && iconName !== undefined && !toolIconAcceptsTint(toolIcon);

  return (
    <WorkLogRow
      icon={
        iconName ? (
          <span
            className={cn(
              "flex size-4 items-center justify-center",
              failed
                ? failedToolIconClassName
                : highlighted
                  ? "text-(color:--ex-text)"
                  : "text-(color:--ex-text-muted)",
            )}
            role={announceFailure ? "img" : undefined}
            aria-label={announceFailure ? gt("Tool call failed") : undefined}
          >
            {renderWorkEntryGlyph({
              hostRender: ctx?.renderToolActivityIcon,
              icon: toolIcon,
              fallbackName: iconName,
              className: "block size-4 shrink-0 stroke-2",
              muted: !highlighted,
            })}
          </span>
        ) : null
      }
      label={
        <span
          className={cn(
            "block truncate",
            highlighted && "text-(color:--ex-text)",
            active && "live-tool-shine",
          )}
        >
          {label}
        </span>
      }
      trailing={
        showTrailingFailureMark ? (
          <X aria-hidden className={cn("size-3 shrink-0", failedToolIconClassName)} />
        ) : null
      }
    />
  );
}

export function LiveWorkEntryTimelineRow({ row }: { readonly row: ConversationWorkLiveRow }) {
  const ctx = use(WorkRowsHostContext);
  const gt = useGT();
  const m = useMessages();
  const label = liveWorkEntryLabel(row.entry, ctx?.workspaceRoot, row.active, m);

  const item = row.entry.projectedItem?.item;
  if (
    item?.type === "approval_request" &&
    ctx?.hasPendingApproval?.(item.requestId) &&
    ctx.renderPendingApproval
  ) {
    return ctx.renderPendingApproval(item.requestId);
  }

  const failed = workEntryDisplayIndicatesToolFailure(row.entry);
  const thoughtLine =
    row.thought && !row.expanded
      ? liveThoughtLine((row.thought.detail ?? "").slice(0, THOUGHT_PREVIEW_SOURCE_MAX_LENGTH))
      : "";
  const thoughtIsStatus = thoughtLine !== "" && row.entry === row.thought;
  const rawMainLabel = thoughtIsStatus ? (
    row.active ? (
      gt("Thinking")
    ) : (
      gt("Thought")
    )
  ) : row.entry.itemType === "reasoning" ? (
    <ChatMarkdown
      inline
      text={(row.entry.detail ?? label).slice(0, THOUGHT_PREVIEW_SOURCE_MAX_LENGTH)}
      cwd={ctx?.markdownCwd}
      parseRawHtml={false}
      extensions={
        row.active ? thoughtPreviewMarkdown(gt("Thinking")) : thoughtPreviewMarkdown(gt("Thought"))
      }
    />
  ) : (
    label
  );
  const resolvedMainLabel =
    ctx?.activeThreadEnvironmentId && ctx.renderThreadReadLabel
      ? ctx.renderThreadReadLabel({
          entry: row.entry,
          displayLabel: label,
          environmentId: ctx.activeThreadEnvironmentId,
          linked: false,
          fallback: rawMainLabel,
        })
      : rawMainLabel;

  return (
    <button
      type="button"
      className={cn(
        "group/live-work flex w-full max-w-full cursor-pointer rounded-(--ex-radius-control) text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--ex-focus-ring)/70",
        thoughtLine ? "flex-col items-start" : "min-h-6 items-center",
      )}
      aria-label={failed ? gt("{label}, tool call failed", { label }) : undefined}
      aria-expanded={row.expanded}
      onClick={() => ctx?.onToggleWorkGroup(row.groupId, row.id)}
    >
      {thoughtLine ? (
        <WorkLogRow
          icon={
            <span className="flex size-4 items-center justify-center text-(color:--ex-text-muted)">
              {renderWorkEntryGlyph({
                hostRender: ctx?.renderToolActivityIcon,
                icon: undefined,
                fallbackName: "brain",
                className: "block size-4 shrink-0 stroke-2",
                muted: true,
              })}
            </span>
          }
          label={
            <span className="line-clamp-4">
              <ChatMarkdown
                inline
                text={thoughtLine}
                cwd={ctx?.markdownCwd}
                parseRawHtml={false}
                extensions={thoughtPreviewMarkdown(gt("Thought"))}
              />
            </span>
          }
          wrapLabel
        />
      ) : null}
      <LiveActivityRow
        label={resolvedMainLabel}
        iconName={workEntryIconName(row.entry)}
        toolIcon={row.entry.toolIcon ?? row.entry.toolSource?.icon}
        failed={failed}
        active={row.active}
      />
    </button>
  );
}

export function WorkGroupToggleTimelineRow({ row }: { readonly row: ConversationWorkToggleRow }) {
  const ctx = use(WorkRowsHostContext);
  return (
    <WorkGroupHeader
      label={row.summary}
      iconName={(row.toolSurface ?? toolGroupSummaryIconName(row.summaryKind)) as WorkEntryIconName}
      toolIcon={row.toolIcon}
      failed={row.hasFailure}
      expanded={row.expanded}
      createdAt={row.createdAt}
      timestampFormat={ctx?.timestampFormat ?? "locale"}
      onToggle={() => ctx?.onToggleWorkGroup(row.groupId, row.id)}
    />
  );
}

function WorkGroupHeader(props: {
  readonly label: string;
  readonly iconName: WorkEntryIconName;
  readonly toolIcon?: ToolActivityIcon | undefined;
  readonly failed?: boolean | undefined;
  readonly expanded: boolean;
  readonly createdAt: string;
  readonly timestampFormat: TimestampFormat;
  readonly onToggle: () => void;
}) {
  const ctx = use(WorkRowsHostContext);
  const gt = useGT();
  return (
    <WorkLogButton
      aria-label={
        props.failed ? gt("{label}, tool call failed", { label: props.label }) : props.label
      }
      aria-expanded={props.expanded}
      onClick={props.onToggle}
      icon={renderWorkEntryGlyph({
        hostRender: ctx?.renderToolActivityIcon,
        icon: props.toolIcon,
        fallbackName: props.iconName,
        className: "size-4 shrink-0 stroke-2 text-(color:--ex-text-muted)",
        muted: true,
      })}
      label={<span className="block truncate">{props.label}</span>}
      trailing={
        <WorkRowTimestamp createdAt={props.createdAt} timestampFormat={props.timestampFormat} />
      }
    />
  );
}

import { notificationChildThreadId } from "@exodus/client-runtime/execution";
import {
  getQuestionAnswerPreview,
  getQuestionAnswerText,
  getQuestionTextPreview,
  hasQuestionAnswer,
  resolveViewedImageAsset,
  toolGroupAction,
  turnItemHasDetail,
  turnItemNeedsDetailFetch,
  workEntryViewedImagePath,
} from "@exodus/client-runtime/execution/work-log";
import {
  ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
  type UserInputAttachmentAnswerPayload,
} from "@exodus/contracts/execution";
import type { EnvironmentId, ThreadId } from "@exodus/contracts/protocol/identity";
import { claudeSkillInvocation } from "@exodus/shared/toolActivity";
import { T, useGT, useMessages } from "gt-react";
import {
  memo,
  use,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { observeResize } from "~/lib/observeResize";
import {
  workEntryDisplayIndicatesToolFailure,
  workEntrySignalsSevereFailure,
  workLogEntryIsToolLike,
  type WorkLogEntry,
} from "~/session-logic";
import { formatUpcomingTimestamp } from "~/timestampFormat";
import { cn } from "~/ui/cn";
import { ArrowCounterClockwise, CaretRight, WarningCircle, X } from "~/ui/icons";
import { Button, InlineButton } from "~/ui/primitives/button";

import ChatMarkdown from "../markdown/blocks/ChatMarkdown";
import { ChatMarkdownAssetImage } from "../markdown/blocks/ChatMarkdownMedia";
import {
  workGroupImageGallery,
  type ConversationImagePreview,
} from "../markdown/pipeline/markdownImageGallery";
import {
  buildToolCallExpandedBody,
  THOUGHT_PREVIEW_SOURCE_MAX_LENGTH,
  thoughtPreviewMarkdown,
  workEntryDisplayLabel,
  workEntryIconName,
  workEntryRawCommand,
  workEntryReadOutput,
  workToneIcon,
} from "./TimelineWorkEntryRow.logic";
import { WorkLogDetails, WorkLogRow } from "./WorkLog";
import {
  DEFAULT_WORK_ROWS_ACTIVITY,
  MESSAGE_HEADING_LEVEL,
  WorkGroupViewContext,
  type ConversationViewedImagesRow,
  WorkRowsActivityContext,
  WorkRowsHostContext,
  WorkRowTimestamp,
  failedToolIconClassName,
  renderWorkEntryGlyph,
  toolIconAcceptsTint,
} from "./workRowContext";

const stopRowToggle = (e: { stopPropagation: () => void }) => e.stopPropagation();

const toolCallExpandedBodyClassName =
  "max-h-64 cursor-text overflow-auto whitespace-pre-wrap break-words font-mono text-(color:--ex-text-muted) text-2xs leading-relaxed select-text";

export function ReasoningTraceContent({
  entries,
}: {
  readonly entries: ReadonlyArray<WorkLogEntry>;
}) {
  const ctx = use(WorkRowsHostContext);
  const { isWorking, latestRunId } = use(WorkRowsActivityContext) ?? DEFAULT_WORK_ROWS_ACTIVITY;
  const isStreaming = (entry: WorkLogEntry) =>
    isWorking && entry.runId === latestRunId && entry.toolLifecycleStatus === "inProgress";
  return (
    <WorkLogDetails followLive={entries.some(isStreaming)}>
      {entries.map((entry) => (
        <ChatMarkdown
          key={entry.id}
          className="text-(color:--ex-text)"
          text={entry.detail ?? ""}
          cwd={ctx?.markdownCwd}
          threadRef={ctx?.threadRef ?? undefined}
          skills={ctx?.skills}
          isStreaming={isStreaming(entry)}
          headingLevelOffset={MESSAGE_HEADING_LEVEL}
          onUseArtifactTemplate={ctx?.onUseArtifactTemplate}
          onImageExpand={ctx?.onImageExpand}
          lineBreaks
        />
      ))}
    </WorkLogDetails>
  );
}

export type WorkEntryRowProps = {
  readonly workEntry: WorkLogEntry;
  readonly workspaceRoot: string | undefined;
  readonly displayLabel?: string | undefined;
  readonly onToggleEntry?: ((collapsed: boolean) => void) | undefined;
  readonly onContentReady?: (() => void) | undefined;
};

export const SimpleWorkEntryRow = memo(function SimpleWorkEntryRow(props: WorkEntryRowProps) {
  const ctx = use(WorkRowsHostContext);
  const item = props.workEntry.projectedItem?.item;
  const childThreadId =
    item?.type === "notification" ? notificationChildThreadId(item.source) : undefined;
  const fallback = <WorkEntryLogRow {...props} />;
  if (item?.type !== "notification" || childThreadId === undefined) {
    return fallback;
  }
  if (ctx?.renderSubagentNotification) {
    return ctx.renderSubagentNotification({ workEntry: props.workEntry, fallback });
  }
  return fallback;
});

export function ViewedImagesTimelineRow({ row }: { readonly row: ConversationViewedImagesRow }) {
  const ctx = use(WorkRowsHostContext);
  const threadRef = ctx?.threadRef;
  if (!threadRef) return null;
  return (
    <div className="flex flex-wrap items-start gap-2 px-0.5" data-image-gallery>
      {row.paths.map((path) => {
        const image = resolveViewedImageAsset(path, {
          threadId: threadRef.threadId,
          workspaceRoot: ctx.workspaceRoot,
        });
        return image ? (
          <ChatMarkdownAssetImage
            key={path}
            environmentId={threadRef.environmentId}
            resource={image.resource}
            alt={image.alt}
            srcFragment={image.srcFragment}
            workspaceRoot={ctx.workspaceRoot}
            maxHeightRem={10}
            onImageExpand={ctx.onImageExpand}
          />
        ) : null;
      })}
    </div>
  );
}

function WorkEntryLogRow(props: WorkEntryRowProps) {
  const { workEntry, workspaceRoot, displayLabel } = props;
  const ctx = use(WorkRowsHostContext);
  const gt = useGT();
  const m = useMessages();
  const groupView = use(WorkGroupViewContext);
  const [expanded, setExpanded] = useState(
    () => groupView?.state.expandedEntries.has(workEntry.id) ?? false,
  );
  const noticeMessage =
    workEntry.structuredPayload?.type === "system_notice"
      ? workEntry.structuredPayload.message
      : null;
  const labelRef = useRef<HTMLSpanElement>(null);
  const [noticeCutOff, setNoticeCutOff] = useState(false);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- only layout knows whether a notice fits its row
  useLayoutEffect(() => {
    const label = labelRef.current;
    if (!label || noticeMessage === null) return;
    const measure = () => setNoticeCutOff(label.scrollWidth > label.clientWidth);
    measure();
    return observeResize(label, measure);
  }, [noticeMessage]);

  const onInitialOutputReady = () => {
    if (groupView) groupView.onContentReady?.(workEntry.id);
    else props.onContentReady?.();
  };
  const toggleExpanded = () => {
    const next = !expanded;
    if (groupView) {
      groupView.onToggleEntry(!next, workEntry.id);
      if (next) groupView.state.expandedEntries.add(workEntry.id);
      else groupView.state.expandedEntries.delete(workEntry.id);
    } else {
      props.onToggleEntry?.(!next);
    }
    setExpanded(next);
  };

  const failureItem = workEntry.projectedItem?.item;
  if (
    failureItem?.type === "approval_request" &&
    ctx?.hasPendingApproval?.(failureItem.requestId) &&
    ctx.renderPendingApproval
  ) {
    return ctx.renderPendingApproval(failureItem.requestId);
  }
  if (failureItem?.type === "error" && failureItem.status === "failed") {
    const warning = failureItem.failure.class === "usage_limit";
    const resetAt = failureItem.failure.resetAt;
    const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    const timestampFormat = ctx?.timestampFormat ?? "locale";
    const resetTime = resetAt
      ? `${formatUpcomingTimestamp(resetAt, timestampFormat, undefined, timeZone, m)} (${timeZone})`
      : null;
    const label = warning
      ? resetTime
        ? gt("Usage limit reached. Retry after {resetTime}.", { resetTime })
        : gt("Usage limit reached.")
      : workEntry.label;
    const retryRunId =
      failureItem.runId !== null &&
      ctx?.retryableWorkspacePreparationRunIds.has(failureItem.runId) &&
      failureItem.failure.code === ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE
        ? failureItem.runId
        : null;
    return (
      <WorkLogRow
        data-v2-item-type="error"
        data-v2-item-visibility={workEntry.projectedItem?.visibility}
        wrapLabel
        icon={
          <WarningCircle
            className={cn(
              "size-4",
              warning ? "text-(color:--ex-warning)" : "text-(color:--ex-error)",
            )}
          />
        }
        label={
          <span
            className={cn(
              "text-sm font-medium",
              warning ? "text-(color:--ex-warning)" : "text-(color:--ex-error)",
            )}
          >
            {label}
          </span>
        }
        trailing={
          <WorkRowTimestamp
            createdAt={workEntry.createdAt}
            timestampFormat={timestampFormat}
            alwaysVisible
          />
        }
      >
        {!warning ? (
          <p className="ms-7 whitespace-pre-wrap break-words py-1 text-sm leading-relaxed text-(color:--ex-text)/80">
            {failureItem.failure.message}
          </p>
        ) : null}
        {retryRunId !== null && ctx?.onRetryWorkspacePreparation ? (
          <div className="ms-7 pb-1">
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => ctx.onRetryWorkspacePreparation?.(retryRunId)}
            >
              <ArrowCounterClockwise aria-hidden />
              <T>Retry</T>
            </Button>
          </div>
        ) : null}
      </WorkLogRow>
    );
  }

  const timestampFormat = ctx?.timestampFormat ?? "locale";
  const threadRef = ctx?.threadRef ?? null;
  const activeEnvironmentId = ctx?.activeThreadEnvironmentId;
  const iconConfig = workToneIcon(workEntry.tone);
  const showWarningIndicator = workEntry.sourceActivityKind === "runtime.warning";
  const showFailedIndicator =
    !showWarningIndicator && workEntryDisplayIndicatesToolFailure(workEntry);
  const showDestructiveRowStyle =
    !showWarningIndicator &&
    showFailedIndicator &&
    (workEntrySignalsSevereFailure(workEntry) || !workLogEntryIsToolLike(workEntry));
  const entryIconName =
    showWarningIndicator || showDestructiveRowStyle ? "circle-alert" : workEntryIconName(workEntry);
  const entryToolIcon =
    showWarningIndicator || showDestructiveRowStyle
      ? undefined
      : (workEntry.toolIcon ?? workEntry.toolSource?.icon);
  const isReasoning = workEntry.itemType === "reasoning";
  const questionHeading = workEntry.questionAnswer
    ? getQuestionTextPreview(workEntry.questionAnswer)
    : "";
  const previewText =
    isReasoning && expanded
      ? workEntry.toolLifecycleStatus === "inProgress"
        ? gt("Thinking")
        : gt("Thought")
      : questionHeading || (displayLabel ?? workEntryDisplayLabel(workEntry, workspaceRoot, m));
  const answerPreview =
    workEntry.questionAnswer && hasQuestionAnswer(workEntry.questionAnswer)
      ? getQuestionAnswerPreview(workEntry.questionAnswer)
      : null;
  const viewedImagePath = workEntryViewedImagePath(workEntry);
  const payload = workEntry.structuredPayload;
  const skill =
    payload?.type === "dynamic_tool"
      ? claudeSkillInvocation(payload.toolName, payload.input)
      : undefined;
  const plainOutput =
    toolGroupAction(workEntry) === "read"
      ? workEntryReadOutput(workEntry, workspaceRoot)
      : skill
        ? (skill.args ?? null)
        : undefined;
  const viewedImage =
    viewedImagePath && threadRef
      ? resolveViewedImageAsset(viewedImagePath, {
          threadId: threadRef.threadId,
          workspaceRoot,
        })
      : null;
  const groupViewedImages = groupView?.viewedImages;
  const expandImage = (preview: ConversationImagePreview) => {
    if (!ctx?.onImageExpand) return;
    ctx.onImageExpand(
      viewedImage && groupViewedImages
        ? workGroupImageGallery(groupViewedImages, viewedImagePath, preview)
        : preview,
    );
  };
  const canExpand =
    previewText.trim().length > 0 ||
    (workEntry.itemType === "dynamic_tool" && workEntry.toolData !== undefined) ||
    Boolean(
      workEntryRawCommand(workEntry) ||
      workEntry.command?.trim() ||
      workEntry.detail?.trim() ||
      workEntry.changedFiles?.length ||
      viewedImage,
    );
  const expandedBody =
    expanded && !isReasoning
      ? plainOutput !== undefined
        ? plainOutput
        : buildToolCallExpandedBody(
            workEntry,
            workspaceRoot,
            previewText,
            viewedImage ? viewedImagePath : null,
            m,
          )
      : null;
  const plainOutputFetches =
    plainOutput !== undefined &&
    workEntry.projectedItem !== undefined &&
    turnItemNeedsDetailFetch(workEntry.projectedItem.item);
  const canExpandProjectedItem =
    (noticeMessage === null || noticeCutOff) &&
    (plainOutput !== undefined
      ? Boolean(plainOutput || viewedImage || workEntry.questionAnswer || plainOutputFetches)
      : workEntry.projectedItem === undefined
        ? canExpand
        : isReasoning
          ? Boolean(workEntry.detail?.trim())
          : Boolean(
              viewedImage ||
              workEntry.questionAnswer ||
              turnItemHasDetail(workEntry.projectedItem.item),
            ));
  const iconWrapperClass = cn(
    "flex size-4 items-center justify-center",
    showWarningIndicator
      ? "text-(color:--ex-warning)"
      : showDestructiveRowStyle
        ? "text-(color:--ex-error)"
        : showFailedIndicator
          ? failedToolIconClassName
          : workEntry.tone === "tool"
            ? "text-(color:--ex-text-muted)"
            : iconConfig.className,
  );
  const headingClass = showWarningIndicator
    ? "font-medium text-(color:--ex-warning)"
    : showDestructiveRowStyle
      ? "font-medium text-(color:--ex-error)"
      : workLogEntryIsToolLike(workEntry)
        ? "text-(color:--ex-text-muted)"
        : "text-(color:--ex-text)/80";
  const accessiblePreview = [previewText, answerPreview].filter(Boolean).join(": ");
  const accessibleDisplayText = showFailedIndicator
    ? gt("{label}, tool call failed", { label: accessiblePreview })
    : accessiblePreview;
  const rowToggleProps = canExpandProjectedItem
    ? {
        role: "button" as const,
        tabIndex: 0 as const,
        "aria-label": accessibleDisplayText,
        "aria-expanded": expanded,
        onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
          if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            toggleExpanded();
          }
        },
      }
    : undefined;
  const plainLabelNode = (
    <>
      {isReasoning && !expanded ? (
        <ChatMarkdown
          inline
          text={(workEntry.detail ?? previewText).slice(0, THOUGHT_PREVIEW_SOURCE_MAX_LENGTH)}
          cwd={ctx?.markdownCwd}
          parseRawHtml={false}
          extensions={
            workEntry.toolLifecycleStatus === "inProgress"
              ? thoughtPreviewMarkdown(gt("Thinking"))
              : thoughtPreviewMarkdown(gt("Thought"))
          }
        />
      ) : (
        previewText
      )}
    </>
  );
  const renderedLabel =
    !isReasoning && activeEnvironmentId && ctx?.renderThreadReadLabel
      ? ctx.renderThreadReadLabel({
          entry: workEntry,
          displayLabel: previewText,
          environmentId: activeEnvironmentId,
          linked: true,
          fallback: plainLabelNode,
        })
      : plainLabelNode;

  return (
    <WorkLogRow
      data-work-entry-id={workEntry.id}
      data-v2-item-type={workEntry.projectedItem?.item.type}
      data-v2-item-visibility={workEntry.projectedItem?.visibility}
      onClick={canExpandProjectedItem ? toggleExpanded : undefined}
      toggle={rowToggleProps}
      icon={
        <span
          className={iconWrapperClass}
          role={showFailedIndicator ? "img" : undefined}
          aria-label={showFailedIndicator ? gt("Tool call failed") : undefined}
        >
          {renderWorkEntryGlyph({
            hostRender: ctx?.renderToolActivityIcon,
            icon: entryToolIcon,
            fallbackName: entryIconName,
            className: "block size-4 shrink-0 stroke-2",
            muted: true,
          })}
        </span>
      }
      label={
        <div className="min-w-0 flex-1 overflow-hidden">
          <p className="flex min-w-0 w-full items-baseline gap-1.5 text-sm leading-relaxed">
            <span
              ref={labelRef}
              className={cn(answerPreview ? "min-w-0" : "min-w-0 flex-1", "truncate", headingClass)}
            >
              {renderedLabel}
            </span>
            {answerPreview ? (
              <span
                className={cn(
                  "min-w-0 truncate",
                  !expanded &&
                    workEntry.questionAnswer &&
                    hasQuestionAnswer(workEntry.questionAnswer)
                    ? "text-(color:--ex-text)"
                    : "text-(color:--ex-text-muted)",
                )}
              >
                {answerPreview}
              </span>
            ) : null}
          </p>
        </div>
      }
      trailing={
        <>
          {noticeMessage === null ? (
            <WorkRowTimestamp createdAt={workEntry.createdAt} timestampFormat={timestampFormat} />
          ) : null}
          {createdThreadAction(workEntry, gt, ctx?.onOpenThread)}
          {notifiedSubagentAction(workEntry, gt, ctx?.onOpenThread)}
          {showFailedIndicator &&
          !showDestructiveRowStyle &&
          !toolIconAcceptsTint(entryToolIcon) ? (
            <X aria-hidden className={cn("size-3 shrink-0", failedToolIconClassName)} />
          ) : null}
          {canExpandProjectedItem ? (
            <span className="flex size-4 shrink-0 items-center justify-center" aria-hidden>
              <CaretRight
                className={cn(
                  "size-3 shrink-0 text-(color:--ex-text-muted) opacity-70 transition-transform duration-200",
                  expanded && "rotate-90",
                )}
              />
            </span>
          ) : null}
        </>
      }
    >
      {expanded && viewedImage && threadRef ? (
        <WorkLogDetails kind="media">
          <ChatMarkdownAssetImage
            environmentId={threadRef.environmentId}
            resource={viewedImage.resource}
            alt={viewedImage.alt}
            srcFragment={viewedImage.srcFragment}
            workspaceRoot={workspaceRoot}
            maxHeightRem={16}
            onImageExpand={expandImage}
          />
        </WorkLogDetails>
      ) : null}
      {expanded && workEntry.questionAnswer ? (
        <QuestionAnswerHistory
          answer={workEntry.questionAnswer}
          environmentId={activeEnvironmentId}
          renderAttachments={ctx?.renderQuestionAttachments}
        />
      ) : null}
      {expanded && isReasoning ? <ReasoningTraceContent entries={[workEntry]} /> : null}
      {expanded &&
      !isReasoning &&
      !workEntry.questionAnswer &&
      canExpandProjectedItem &&
      (expandedBody ||
        plainOutputFetches ||
        (workEntry.projectedItem && plainOutput === undefined)) ? (
        <WorkLogDetails kind="panel">
          {workEntry.projectedItem &&
          plainOutput === undefined &&
          activeEnvironmentId &&
          ctx?.renderWorkEntryDetail ? (
            ctx.renderWorkEntryDetail({
              mode: "inspector",
              workEntry,
              environmentId: activeEnvironmentId,
              cwd: ctx.markdownCwd,
              workspaceRoot,
              onInitialOutputReady,
              onImageExpand: expandImage,
            })
          ) : (
            <>
              {expandedBody ? (
                <pre className={toolCallExpandedBodyClassName}>{expandedBody}</pre>
              ) : null}
              {plainOutputFetches &&
              workEntry.projectedItem &&
              activeEnvironmentId &&
              ctx?.renderWorkEntryDetail
                ? ctx.renderWorkEntryDetail({
                    mode: "fetched-output",
                    workEntry,
                    environmentId: activeEnvironmentId,
                    cwd: ctx.markdownCwd,
                    workspaceRoot,
                    onInitialOutputReady,
                    onImageExpand: expandImage,
                  })
                : null}
            </>
          )}
        </WorkLogDetails>
      ) : null}
    </WorkLogRow>
  );
}

function createdThreadAction(
  workEntry: WorkLogEntry,
  gt: ReturnType<typeof useGT>,
  onOpenThread: ((threadId: ThreadId) => void) | undefined,
) {
  const createdThread =
    workEntry.projectedItem?.item.type === "thread_created"
      ? workEntry.projectedItem.item
      : undefined;
  if (!createdThread || !onOpenThread) return null;
  return (
    <button
      type="button"
      className="shrink-0 rounded-(--ex-radius-control) text-sm text-(color:--ex-accent) hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--ex-focus-ring)"
      aria-label={
        createdThread.title != null
          ? gt("Open {title}", { title: createdThread.title })
          : gt("Open created thread")
      }
      onClick={(event) => {
        event.stopPropagation();
        onOpenThread(createdThread.targetThreadId);
      }}
      onKeyDown={stopRowToggle}
    >
      <T>Open chat</T>
    </button>
  );
}

function notifiedSubagentAction(
  workEntry: WorkLogEntry,
  gt: ReturnType<typeof useGT>,
  onOpenThread: ((threadId: ThreadId) => void) | undefined,
) {
  const notifiedSubagentThreadId =
    workEntry.projectedItem?.item.type === "notification"
      ? notificationChildThreadId(workEntry.projectedItem.item.source)
      : undefined;
  if (!notifiedSubagentThreadId || !onOpenThread) return null;
  return (
    <InlineButton
      aria-label={gt("Open subagent thread")}
      onClick={(event) => {
        event.stopPropagation();
        onOpenThread(notifiedSubagentThreadId);
      }}
      onKeyDown={stopRowToggle}
    >
      <T>Open subagent</T>
    </InlineButton>
  );
}

function QuestionAnswerHistory({
  answer,
  environmentId,
  renderAttachments,
}: {
  readonly answer: UserInputAttachmentAnswerPayload;
  readonly environmentId: EnvironmentId | undefined;
  readonly renderAttachments:
    | ((props: {
        readonly environmentId: EnvironmentId;
        readonly attachments: ReadonlyArray<{
          readonly id: string;
          readonly name: string;
          readonly type: string;
        }>;
      }) => ReactNode)
    | undefined;
}) {
  return (
    <div className="ms-7 mt-2 space-y-2" onClick={stopRowToggle}>
      {[
        ...new Set([
          ...Object.keys(answer.questionTextById ?? {}),
          ...Object.keys(answer.answers),
          ...Object.keys(answer.attachmentsByQuestionId),
        ]),
      ].map((questionId) => {
        const questionAttachments = answer.attachmentsByQuestionId[questionId] ?? [];
        const renderedAttachments =
          environmentId && questionAttachments.length > 0 && renderAttachments
            ? renderAttachments({ environmentId, attachments: questionAttachments })
            : null;
        return (
          <div key={questionId} className="space-y-1">
            {answer.questionTextById?.[questionId] ? (
              <p className="whitespace-pre-wrap text-sm text-(color:--ex-text-muted)">
                {answer.questionTextById[questionId]}
              </p>
            ) : null}
            {getQuestionAnswerText(answer.answers[questionId]) ? (
              <p className="ms-3 whitespace-pre-wrap text-sm text-(color:--ex-text-muted)">
                {getQuestionAnswerText(answer.answers[questionId])}
              </p>
            ) : null}
            {renderedAttachments ?? (
              <div className="flex flex-wrap gap-2">
                {questionAttachments.map((attachment) => (
                  <span
                    key={attachment.id}
                    className="text-sm text-(color:--ex-text-muted) underline"
                  >
                    {attachment.name}
                  </span>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

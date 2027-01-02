import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import type {
  ExecutionRuntimeRequest,
  ProviderApprovalDecision,
  ProviderUserInputAnswers,
  UserInputAttachments,
} from "@exodus/contracts/execution";
import type { RuntimeRequestId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";

import { CaretDown } from "~/ui/icons";
import { ApprovalChoices } from "~/domains/interaction/approval/ApprovalPrompt";
import {
  CRISP_TRANSITION,
  EXODUS_EASE_SPATIAL,
  INSTANT_TRANSITION,
  readDomReducedMotion,
  REQUEST_FOLD_DURATION_MS,
  useExodusReducedMotion,
} from "~/ui/motion/motionTokens";

import { TimelineUserInputBody } from "./requests/TimelineUserInputBody";
import "./timeline.css";

export interface TimelineApprovalResponseInput {
  readonly item: TimelineWindowItem;
  readonly requestId: RuntimeRequestId;
  readonly decision: ProviderApprovalDecision;
}

export interface TimelineUserInputResponseInput {
  readonly item: TimelineWindowItem;
  readonly requestId: RuntimeRequestId;
  readonly answers: ProviderUserInputAnswers;
}

export type TimelineRuntimeRequestResponsePayload =
  | { readonly decision: ProviderApprovalDecision; readonly feedback?: string | undefined }
  | {
      readonly answers: ProviderUserInputAnswers;
      readonly attachmentsByQuestionId?: UserInputAttachments | undefined;
    };

export interface TimelineRuntimeRequestRespondInput {
  readonly item: TimelineWindowItem;
  readonly requestId: RuntimeRequestId;
  readonly payload: TimelineRuntimeRequestResponsePayload;
}

export type TimelineRuntimeRequestRespondHandler = (
  input: TimelineRuntimeRequestRespondInput,
) => Promise<boolean> | boolean | void;

export interface TimelineRuntimeRequestCardProps {
  readonly row: TimelineWindowItem;
  readonly runtimeRequestStatus?: ExecutionRuntimeRequest["status"] | undefined;
  readonly onRespondRuntimeRequest?: TimelineRuntimeRequestRespondHandler | undefined;
  readonly onRespondApproval?:
    | ((input: TimelineApprovalResponseInput) => Promise<boolean> | boolean | void)
    | undefined;
  readonly onRespondUserInput?:
    | ((input: TimelineUserInputResponseInput) => Promise<boolean> | boolean | void)
    | undefined;
}

type SubmissionStatus = "idle" | "submitting" | "committed" | "error";
type RuntimeRequestStatus = ExecutionRuntimeRequest["status"];
type UserInputTurnItem = Extract<
  TimelineWindowItem["item"],
  { readonly type: "user_input_request" }
>;

function isTerminalRuntimeRequestStatus(
  status: RuntimeRequestStatus | undefined,
): status is "expired" | "cancelled" | "resolved" {
  return status === "expired" || status === "cancelled" || status === "resolved";
}

export function mergeRuntimeRequestStatus(
  liveStatus: RuntimeRequestStatus | undefined,
  persistedStatus: RuntimeRequestStatus | undefined,
): RuntimeRequestStatus | undefined {
  if (isTerminalRuntimeRequestStatus(liveStatus)) return liveStatus;
  if (isTerminalRuntimeRequestStatus(persistedStatus)) return persistedStatus;
  return liveStatus ?? persistedStatus;
}

function isPendingItemStatus(status: TimelineWindowItem["item"]["status"]): boolean {
  return status === "pending" || status === "running" || status === "waiting";
}

function hasRecordedUserInputAnswer(questionAnswer: UserInputTurnItem["questionAnswer"]): boolean {
  if (!questionAnswer) return false;
  if (Object.keys(questionAnswer.answers).length > 0) return true;
  return Object.values(questionAnswer.attachmentsByQuestionId).some(
    (attachments) => attachments.length > 0,
  );
}

function formatQuestionAnswerValue(
  question: UserInputTurnItem["questions"][number] | undefined,
  raw: unknown,
): string {
  const resolveLabel = (entry: string) => {
    const trimmed = entry.trim();
    if (!question) return trimmed;
    const matched = question.options.find(
      (option) => (option.value ?? option.label) === trimmed || option.label === trimmed,
    );
    return matched ? matched.label : trimmed;
  };
  if (typeof raw === "string") return resolveLabel(raw);
  if (Array.isArray(raw)) {
    return raw
      .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
      .map(resolveLabel)
      .join(", ");
  }
  return "";
}

function summarizeRecordedUserInputAnswer(item: UserInputTurnItem): string | null {
  const recorded = item.questionAnswer;
  if (!recorded) return null;
  const parts: string[] = [];
  for (const question of item.questions) {
    if (!Object.hasOwn(recorded.answers, question.id)) continue;
    const formatted = formatQuestionAnswerValue(question, recorded.answers[question.id]);
    if (formatted.length > 0) parts.push(formatted);
  }
  if (parts.length === 0) {
    for (const [questionId, raw] of Object.entries(recorded.answers)) {
      const question = item.questions.find((candidate) => candidate.id === questionId);
      const formatted = formatQuestionAnswerValue(question, raw);
      if (formatted.length > 0) parts.push(formatted);
    }
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

type UserInputDisplayState = "pending" | "answered" | "cancelled" | "failed" | "expired" | "closed";

function resolveUserInputDisplayState(
  item: UserInputTurnItem,
  runtimeRequestStatus: RuntimeRequestStatus | undefined,
): UserInputDisplayState {
  if (runtimeRequestStatus === "expired") return "expired";
  if (runtimeRequestStatus === "cancelled") return "cancelled";
  const hasAnswer = hasRecordedUserInputAnswer(item.questionAnswer);
  if (runtimeRequestStatus === "resolved") {
    return hasAnswer ? "answered" : "closed";
  }
  if (hasAnswer && (item.status === "completed" || isPendingItemStatus(item.status))) {
    return "answered";
  }
  if (isPendingItemStatus(item.status) && !hasAnswer) return "pending";
  switch (item.status) {
    case "cancelled":
    case "interrupted":
      return "cancelled";
    case "failed":
      return "failed";
    default:
      return "closed";
  }
}

async function runRequestSubmission(
  action: () => Promise<boolean> | boolean | void,
): Promise<"committed" | "error"> {
  try {
    const accepted = await action();
    return accepted === false ? "error" : "committed";
  } catch {
    return "error";
  }
}

// The pending controls disappear immediately on settlement, including remote settlement.
// Only their previous height is retained, never an interactive or visual copy of the form.
function useRequestFocus(reducedMotion: boolean) {
  const [focus] = useState(() => {
    let restore = false;
    let pendingHeight = 0;
    let allowsMotion = !reducedMotion;
    let animation: Animation | null = null;
    function cancel() {
      animation?.cancel();
      animation = null;
    }
    return {
      setReducedMotion(reduced: boolean) {
        allowsMotion = !reduced;
        if (reduced) cancel();
      },
      pending(node: HTMLDivElement | null) {
        if (!node) return;
        return () => {
          restore = node.contains(node.ownerDocument.activeElement);
          pendingHeight = node.offsetHeight;
        };
      },
      receipt(node: HTMLDivElement | null) {
        if (!node) return;
        if (restore) {
          restore = false;
          (node.querySelector<HTMLButtonElement>("button") ?? node).focus({ preventScroll: true });
        }
        const previousHeight = pendingHeight;
        pendingHeight = 0;
        const section = node.parentElement;
        const height = node.offsetHeight;
        if (
          section &&
          previousHeight > height &&
          allowsMotion &&
          !readDomReducedMotion() &&
          node.ownerDocument.visibilityState === "visible" &&
          typeof section.animate === "function"
        ) {
          cancel();
          animation = section.animate(
            [{ blockSize: previousHeight + "px" }, { blockSize: height + "px" }],
            {
              duration: REQUEST_FOLD_DURATION_MS,
              easing: "cubic-bezier(" + EXODUS_EASE_SPATIAL.join(",") + ")",
            },
          );
          animation.id = "exodus-request-fold";
        }
        // Expanding details interrupts the fold rather than clipping the new content.
        node.addEventListener("click", cancel, { once: true });
        return () => {
          node.removeEventListener("click", cancel);
          cancel();
        };
      },
    };
  });
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Cancel the DOM height animation if the user enables reduced motion while it is running.
  useEffect(() => {
    focus.setReducedMotion(reducedMotion);
  }, [focus, reducedMotion]);
  return focus;
}

function ApprovalRequestCard({
  row,
  runtimeRequestStatus,
  onRespondApproval,
}: {
  readonly row: TimelineWindowItem;
  readonly runtimeRequestStatus: RuntimeRequestStatus | undefined;
  readonly onRespondApproval: TimelineRuntimeRequestCardProps["onRespondApproval"];
}) {
  const gt = useGT();
  const reducedMotion = useExodusReducedMotion();
  const { pending: pendingRef, receipt: receiptRef } = useRequestFocus(reducedMotion);
  const [status, setStatus] = useState<SubmissionStatus>("idle");
  const [activeDecision, setActiveDecision] = useState<ProviderApprovalDecision | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const submittingRef = useRef(false);
  const item = row.item;
  if (item.type !== "approval_request") return null;

  const authoritativeStatus = mergeRuntimeRequestStatus(
    runtimeRequestStatus,
    row.runtimeRequestStatus,
  );
  const isPending =
    isPendingItemStatus(item.status) && !isTerminalRuntimeRequestStatus(authoritativeStatus);
  const displayStatus = isPending
    ? "pending"
    : authoritativeStatus === "expired"
      ? "expired"
      : authoritativeStatus === "cancelled"
        ? "cancelled"
        : authoritativeStatus === "resolved"
          ? "resolved"
          : item.status;
  const isBusy = status === "submitting" || status === "committed";
  const disabled = !isPending || !onRespondApproval || isBusy;
  const heading = item.title ?? gt("Approval required");
  const hasDetails = Boolean(item.prompt || item.reason);

  const handleDecision = async (decision: ProviderApprovalDecision) => {
    if (disabled || submittingRef.current || !onRespondApproval) return;
    submittingRef.current = true;
    setActiveDecision(decision);
    setStatus("submitting");
    const nextStatus = await runRequestSubmission(() =>
      onRespondApproval({ item: row, requestId: item.requestId, decision }),
    );
    setStatus(nextStatus);
    if (nextStatus === "error") setActiveDecision(null);
    submittingRef.current = false;
  };

  const isResolved = displayStatus === "completed" || displayStatus === "resolved";
  const receiptTone =
    displayStatus === "expired"
      ? "expired"
      : isResolved
        ? "resolved"
        : displayStatus === "failed"
          ? "failed"
          : "closed";

  return (
    <section
      data-slot="timeline-runtime-request"
      data-request-kind="approval"
      data-timeline-runtime-request-id={item.requestId}
      data-request-actionable={!disabled ? "true" : undefined}
      data-request-status={displayStatus}
      data-folded={!isPending ? "true" : undefined}
      aria-label={heading}
    >
      <AnimatePresence initial={false}>
        {!isPending ? (
          <motion.div
            key="folded"
            ref={receiptRef}
            tabIndex={-1}
            layout="position"
            data-slot="timeline-request-folded"
            initial={reducedMotion ? false : { opacity: 0, y: -3 }}
            animate={{ opacity: 1, y: 0 }}
            transition={reducedMotion ? INSTANT_TRANSITION : CRISP_TRANSITION}
          >
            <div data-slot="timeline-request-receipt">
              <div data-slot="timeline-request-receipt-main">
                <span
                  data-slot="timeline-request-receipt-dot"
                  data-tone={receiptTone}
                  aria-hidden="true"
                />
                <span data-slot="timeline-request-receipt-title">{heading}</span>
                {item.appName ? (
                  <span data-slot="timeline-request-receipt-meta">· {item.appName}</span>
                ) : null}
              </div>
              <div data-slot="timeline-request-receipt-trailing">
                <span data-slot="timeline-request-receipt-status" data-tone={receiptTone}>
                  {displayStatus === "expired" ? (
                    <T>Expired</T>
                  ) : displayStatus === "cancelled" ? (
                    <T>Cancelled</T>
                  ) : displayStatus === "failed" ? (
                    <T>Failed</T>
                  ) : displayStatus === "interrupted" ? (
                    <T>Interrupted</T>
                  ) : isResolved ? (
                    <T>Resolved</T>
                  ) : (
                    <T>Closed</T>
                  )}
                </span>
                {hasDetails ? (
                  <button
                    type="button"
                    data-slot="timeline-request-receipt-toggle"
                    aria-expanded={detailsOpen}
                    aria-label={detailsOpen ? gt("Hide details") : gt("Show details")}
                    onClick={() => setDetailsOpen((open) => !open)}
                  >
                    <CaretDown size={12} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            </div>
            {hasDetails && detailsOpen ? (
              <div data-slot="timeline-request-receipt-details">
                {item.prompt ? (
                  <div data-slot="timeline-runtime-request-detail">
                    <span data-slot="timeline-runtime-request-prompt-prefix" aria-hidden="true">
                      $
                    </span>
                    <span data-slot="timeline-runtime-request-command">{item.prompt}</span>
                  </div>
                ) : null}
                {item.reason ? (
                  <p data-slot="timeline-runtime-request-reason">{item.reason}</p>
                ) : null}
              </div>
            ) : null}
          </motion.div>
        ) : null}
      </AnimatePresence>
      {isPending && (
        <div data-slot="timeline-request-surface" ref={pendingRef}>
          <header data-slot="timeline-runtime-request-header">
            <span data-slot="timeline-runtime-request-title">{heading}</span>
            {item.appName ? (
              <span data-slot="timeline-runtime-request-app">{item.appName}</span>
            ) : null}
          </header>

          {item.prompt ? (
            <div data-slot="timeline-runtime-request-detail">
              <span data-slot="timeline-runtime-request-prompt-prefix" aria-hidden="true">
                $
              </span>
              <span data-slot="timeline-runtime-request-command">{item.prompt}</span>
            </div>
          ) : null}
          {item.reason ? <p data-slot="timeline-runtime-request-reason">{item.reason}</p> : null}

          {status === "error" ? (
            <p data-slot="timeline-runtime-request-error" role="alert">
              <T>The response could not be confirmed.</T>
            </p>
          ) : null}

          {onRespondApproval ? (
            <div data-slot="timeline-runtime-request-actions">
              <ApprovalChoices
                request={item}
                disabled={disabled}
                busyDecision={isBusy ? activeDecision : null}
                onChoose={(decision) => void handleDecision(decision)}
              />
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}

function UserInputRequestCard({
  row,
  runtimeRequestStatus,
  onRespondUserInput,
}: {
  readonly row: TimelineWindowItem;
  readonly runtimeRequestStatus: ExecutionRuntimeRequest["status"] | undefined;
  readonly onRespondUserInput: TimelineRuntimeRequestCardProps["onRespondUserInput"];
}) {
  const gt = useGT();
  const reducedMotion = useExodusReducedMotion();
  const { pending: pendingRef, receipt: receiptRef } = useRequestFocus(reducedMotion);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const item = row.item;
  if (item.type !== "user_input_request") return null;

  const displayState = resolveUserInputDisplayState(
    item,
    mergeRuntimeRequestStatus(runtimeRequestStatus, row.runtimeRequestStatus),
  );
  const isPending = displayState === "pending";
  const heading = item.title ?? item.questions[0]?.question ?? gt("Question");

  const answerSummary = displayState === "answered" ? summarizeRecordedUserInputAnswer(item) : null;
  const hasDetails = item.questions.length > 0;
  const receiptTone =
    displayState === "answered"
      ? "resolved"
      : displayState === "expired"
        ? "expired"
        : displayState === "failed"
          ? "failed"
          : "closed";

  return (
    <section
      data-slot="timeline-runtime-request"
      data-request-kind="user_input"
      data-timeline-runtime-request-id={item.requestId}
      data-request-actionable={isPending && onRespondUserInput ? "true" : undefined}
      data-request-status={displayState}
      data-folded={!isPending ? "true" : undefined}
      aria-label={heading}
    >
      <AnimatePresence initial={false}>
        {!isPending ? (
          <motion.div
            key="folded"
            ref={receiptRef}
            tabIndex={-1}
            layout="position"
            data-slot="timeline-request-folded"
            initial={reducedMotion ? false : { opacity: 0, y: -3 }}
            animate={{ opacity: 1, y: 0 }}
            transition={reducedMotion ? INSTANT_TRANSITION : CRISP_TRANSITION}
          >
            <div data-slot="timeline-request-receipt">
              <div data-slot="timeline-request-receipt-main">
                <span
                  data-slot="timeline-request-receipt-dot"
                  data-tone={receiptTone}
                  aria-hidden="true"
                />
                <span data-slot="timeline-request-receipt-title">{heading}</span>
                {answerSummary ? (
                  <span data-slot="timeline-request-receipt-answer">· {answerSummary}</span>
                ) : null}
              </div>
              <div data-slot="timeline-request-receipt-trailing">
                <span data-slot="timeline-request-receipt-status" data-tone={receiptTone}>
                  {displayState === "answered" ? (
                    <T>Answered</T>
                  ) : displayState === "cancelled" ? (
                    <T>Cancelled</T>
                  ) : displayState === "failed" ? (
                    <T>Failed</T>
                  ) : displayState === "expired" ? (
                    <T>Expired</T>
                  ) : (
                    <T>Closed</T>
                  )}
                </span>
                {hasDetails ? (
                  <button
                    type="button"
                    data-slot="timeline-request-receipt-toggle"
                    aria-expanded={detailsOpen}
                    aria-label={detailsOpen ? gt("Hide details") : gt("Show details")}
                    onClick={() => setDetailsOpen((open) => !open)}
                  >
                    <CaretDown size={12} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            </div>
            {hasDetails && detailsOpen ? (
              <div data-slot="timeline-request-receipt-details">
                {item.questions.map((question) => {
                  const recordedRaw = item.questionAnswer?.answers[question.id];
                  const recordedText = formatQuestionAnswerValue(question, recordedRaw);
                  return (
                    <div key={question.id} data-slot="timeline-request-receipt-question">
                      <p data-slot="timeline-request-receipt-question-text">{question.question}</p>
                      {recordedText.length > 0 ? (
                        <p data-slot="timeline-request-receipt-question-answer">{recordedText}</p>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
          </motion.div>
        ) : null}
      </AnimatePresence>
      {isPending && (
        <div data-slot="timeline-request-surface" ref={pendingRef}>
          <TimelineUserInputBody
            row={row}
            item={item}
            heading={heading}
            onRespondUserInput={onRespondUserInput}
          />
        </div>
      )}
    </section>
  );
}

export function TimelineRuntimeRequestCard({
  row,
  runtimeRequestStatus,
  onRespondRuntimeRequest,
  onRespondApproval,
  onRespondUserInput,
}: TimelineRuntimeRequestCardProps) {
  const item = row.item;
  if (item.type === "approval_request") {
    const respondApproval =
      onRespondApproval ??
      (onRespondRuntimeRequest
        ? ({ item: targetRow, requestId, decision }: TimelineApprovalResponseInput) =>
            onRespondRuntimeRequest({ item: targetRow, requestId, payload: { decision } })
        : undefined);
    return (
      <ApprovalRequestCard
        key={item.requestId}
        row={row}
        runtimeRequestStatus={runtimeRequestStatus}
        onRespondApproval={respondApproval}
      />
    );
  }
  if (item.type === "user_input_request") {
    const respondUserInput =
      onRespondUserInput ??
      (onRespondRuntimeRequest
        ? ({ item: targetRow, requestId, answers }: TimelineUserInputResponseInput) =>
            onRespondRuntimeRequest({ item: targetRow, requestId, payload: { answers } })
        : undefined);
    return (
      <UserInputRequestCard
        key={item.requestId}
        row={row}
        runtimeRequestStatus={runtimeRequestStatus}
        onRespondUserInput={respondUserInput}
      />
    );
  }
  return null;
}

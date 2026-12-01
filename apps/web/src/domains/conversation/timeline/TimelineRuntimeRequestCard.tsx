import {
  buildPendingUserInputAnswers,
  isPendingUserInputOptionSelected,
  seedUserInputDraftAnswers,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
  type PendingUserInputDraftAnswer,
} from "@exodus/client-runtime/execution";
import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import type {
  OrchestrationV2RuntimeRequest,
  ProviderApprovalDecision,
  ProviderUserInputAnswers,
  UserInputAttachments,
} from "@exodus/contracts/execution";
import type { RuntimeRequestId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { useId, useRef, useState } from "react";

import { ChatCircleDots, ShieldCheck } from "~/ui/icons";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { Textarea } from "~/ui/primitives/textarea";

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
  readonly runtimeRequestStatus?: OrchestrationV2RuntimeRequest["status"] | undefined;
  readonly onRespondRuntimeRequest?: TimelineRuntimeRequestRespondHandler | undefined;
  readonly onRespondApproval?:
    | ((input: TimelineApprovalResponseInput) => Promise<boolean> | boolean | void)
    | undefined;
  readonly onRespondUserInput?:
    | ((input: TimelineUserInputResponseInput) => Promise<boolean> | boolean | void)
    | undefined;
}

type SubmissionStatus = "idle" | "submitting" | "committed" | "error";
type RuntimeRequestStatus = OrchestrationV2RuntimeRequest["status"];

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

function hasRecordedUserInputAnswer(
  questionAnswer: Extract<
    TimelineWindowItem["item"],
    { readonly type: "user_input_request" }
  >["questionAnswer"],
): boolean {
  if (!questionAnswer) return false;
  if (Object.keys(questionAnswer.answers).length > 0) return true;
  return Object.values(questionAnswer.attachmentsByQuestionId).some(
    (attachments) => attachments.length > 0,
  );
}

type UserInputDisplayState = "pending" | "answered" | "cancelled" | "failed" | "expired" | "closed";

function resolveUserInputDisplayState(
  item: Extract<TimelineWindowItem["item"], { readonly type: "user_input_request" }>,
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
  const [status, setStatus] = useState<SubmissionStatus>("idle");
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
  const disabled =
    !isPending || !onRespondApproval || status === "submitting" || status === "committed";
  const heading = item.title ?? gt("Approval required");

  const handleDecision = async (decision: ProviderApprovalDecision) => {
    if (disabled || submittingRef.current || !onRespondApproval) return;
    submittingRef.current = true;
    setStatus("submitting");
    try {
      const accepted = await onRespondApproval({ item: row, requestId: item.requestId, decision });
      setStatus(accepted === false ? "error" : "committed");
    } catch {
      setStatus("error");
    }
    submittingRef.current = false;
  };

  return (
    <section
      data-slot="timeline-runtime-request"
      data-request-kind="approval"
      data-request-status={displayStatus}
      aria-label={heading}
    >
      <header data-slot="timeline-runtime-request-header">
        <span data-slot="timeline-runtime-request-title">
          <ShieldCheck size={15} weight="duotone" aria-hidden="true" />
          <span>{heading}</span>
        </span>
        {item.appName ? (
          <Badge variant="outline" size="sm">
            {item.appName}
          </Badge>
        ) : null}
        {!isPending ? (
          <Badge variant="secondary" size="sm">
            {displayStatus === "expired" ? (
              <T>Expired</T>
            ) : displayStatus === "cancelled" ? (
              <T>Cancelled</T>
            ) : item.status === "completed" || authoritativeStatus === "resolved" ? (
              <T>Resolved</T>
            ) : (
              <T>Closed</T>
            )}
          </Badge>
        ) : null}
      </header>

      {item.prompt ? <p data-slot="timeline-runtime-request-detail">{item.prompt}</p> : null}
      {item.reason ? <p data-slot="timeline-runtime-request-reason">{item.reason}</p> : null}

      {isPending && onRespondApproval ? (
        <div data-slot="timeline-runtime-request-actions">
          {item.options && item.options.length > 0 ? (
            item.options.map((option) => (
              <Button
                key={option.decision}
                size="compact"
                variant="outline"
                disabled={disabled}
                onClick={() => void handleDecision(option.decision)}
              >
                {option.label}
              </Button>
            ))
          ) : (
            <>
              <Button
                size="compact"
                disabled={disabled}
                onClick={() => void handleDecision("accept")}
              >
                <T>Approve</T>
              </Button>
              <Button
                size="compact"
                variant="outline"
                disabled={disabled}
                onClick={() => void handleDecision("decline")}
              >
                <T>Deny</T>
              </Button>
            </>
          )}
        </div>
      ) : null}

      {status === "submitting" ? (
        <p data-slot="timeline-runtime-request-feedback" role="status">
          <T>Waiting for server confirmation…</T>
        </p>
      ) : status === "committed" ? (
        <p data-slot="timeline-runtime-request-feedback" role="status">
          <T>Confirmed. Waiting for the update…</T>
        </p>
      ) : status === "error" ? (
        <p data-slot="timeline-runtime-request-error" role="alert">
          <T>The response could not be confirmed.</T>
        </p>
      ) : null}
    </section>
  );
}

function UserInputRequestCard({
  row,
  runtimeRequestStatus,
  onRespondUserInput,
}: {
  readonly row: TimelineWindowItem;
  readonly runtimeRequestStatus: OrchestrationV2RuntimeRequest["status"] | undefined;
  readonly onRespondUserInput: TimelineRuntimeRequestCardProps["onRespondUserInput"];
}) {
  const gt = useGT();
  const formId = useId();
  const item = row.item;
  const [status, setStatus] = useState<SubmissionStatus>("idle");
  const submittingRef = useRef(false);
  const questions = item.type === "user_input_request" ? item.questions : [];
  const [drafts, setDrafts] = useState<Record<string, PendingUserInputDraftAnswer>>(() =>
    seedUserInputDraftAnswers<PendingUserInputDraftAnswer>(questions, {}),
  );

  if (item.type !== "user_input_request") return null;

  const displayState = resolveUserInputDisplayState(
    item,
    mergeRuntimeRequestStatus(runtimeRequestStatus, row.runtimeRequestStatus),
  );
  const isPending = displayState === "pending";
  const disabled =
    !isPending || !onRespondUserInput || status === "submitting" || status === "committed";
  const answers = buildPendingUserInputAnswers(item.questions, drafts);
  const heading = item.title ?? gt("Question");

  const handleSubmit = async () => {
    if (disabled || answers === null || submittingRef.current || !onRespondUserInput) return;
    submittingRef.current = true;
    setStatus("submitting");
    try {
      const accepted = await onRespondUserInput({ item: row, requestId: item.requestId, answers });
      setStatus(accepted === false ? "error" : "committed");
    } catch {
      setStatus("error");
    }
    submittingRef.current = false;
  };

  return (
    <section
      data-slot="timeline-runtime-request"
      data-request-kind="user_input"
      data-request-status={displayState}
      aria-label={heading}
    >
      <header data-slot="timeline-runtime-request-header">
        <span data-slot="timeline-runtime-request-title">
          <ChatCircleDots size={15} weight="duotone" aria-hidden="true" />
          <span>{heading}</span>
        </span>
        {displayState !== "pending" ? (
          <Badge variant="secondary" size="sm">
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
          </Badge>
        ) : null}
      </header>

      {isPending && onRespondUserInput ? (
        <form
          data-slot="timeline-runtime-request-form"
          onSubmit={(event) => {
            event.preventDefault();
            void handleSubmit();
          }}
        >
          {item.questions.map((question) => (
            <fieldset key={question.id} disabled={disabled} data-slot="timeline-runtime-question">
              <legend>{question.question}</legend>
              {question.options.map((option) => {
                const value = option.value ?? option.label;
                return (
                  <label key={value} data-slot="timeline-runtime-option">
                    <input
                      type={question.multiSelect ? "checkbox" : "radio"}
                      name={`${formId}-${question.id}`}
                      checked={isPendingUserInputOptionSelected(
                        question,
                        drafts[question.id],
                        value,
                      )}
                      onChange={() =>
                        setDrafts({
                          ...drafts,
                          [question.id]: togglePendingUserInputOptionSelection(
                            question,
                            drafts[question.id],
                            value,
                          ),
                        })
                      }
                    />
                    <span>
                      {option.label}
                      {option.description ? (
                        <small data-slot="timeline-runtime-option-desc">{option.description}</small>
                      ) : null}
                    </span>
                  </label>
                );
              })}
              {question.allowCustomAnswer !== false ? (
                <Textarea
                  aria-label={gt("Answer to {question}", { question: question.question })}
                  rows={2}
                  size="sm"
                  value={drafts[question.id]?.customAnswer ?? ""}
                  onChange={(event) =>
                    setDrafts({
                      ...drafts,
                      [question.id]: setPendingUserInputCustomAnswer(
                        question,
                        drafts[question.id],
                        event.currentTarget.value,
                      ),
                    })
                  }
                />
              ) : null}
            </fieldset>
          ))}
          <div data-slot="timeline-runtime-request-actions">
            <Button size="compact" type="submit" disabled={disabled || answers === null}>
              <T>Send answer</T>
            </Button>
          </div>
        </form>
      ) : (
        <div data-slot="timeline-runtime-request-summary">
          {item.questions.map((question) => (
            <p key={question.id} data-slot="timeline-runtime-request-detail">
              {question.question}
            </p>
          ))}
        </div>
      )}

      {status === "submitting" ? (
        <p data-slot="timeline-runtime-request-feedback" role="status">
          <T>Waiting for server confirmation…</T>
        </p>
      ) : status === "committed" ? (
        <p data-slot="timeline-runtime-request-feedback" role="status">
          <T>Confirmed. Waiting for the update…</T>
        </p>
      ) : status === "error" ? (
        <p data-slot="timeline-runtime-request-error" role="alert">
          <T>The response could not be confirmed.</T>
        </p>
      ) : null}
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
  if (row.item.type === "approval_request") {
    const respondApproval =
      onRespondApproval ??
      (onRespondRuntimeRequest
        ? ({ item, requestId, decision }: TimelineApprovalResponseInput) =>
            onRespondRuntimeRequest({ item, requestId, payload: { decision } })
        : undefined);
    return (
      <ApprovalRequestCard
        row={row}
        runtimeRequestStatus={runtimeRequestStatus}
        onRespondApproval={respondApproval}
      />
    );
  }
  if (row.item.type === "user_input_request") {
    const respondUserInput =
      onRespondUserInput ??
      (onRespondRuntimeRequest
        ? ({ item, requestId, answers }: TimelineUserInputResponseInput) =>
            onRespondRuntimeRequest({ item, requestId, payload: { answers } })
        : undefined);
    return (
      <UserInputRequestCard
        row={row}
        runtimeRequestStatus={runtimeRequestStatus}
        onRespondUserInput={respondUserInput}
      />
    );
  }
  return null;
}

import { T, Var, useGT } from "gt-react";
import { useId, useState, type ReactNode } from "react";

import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import { ConversationToolTrace } from "~/domains/conversation/trace/ConversationToolTrace";
import { WorkerAvatar } from "~/ui/brand/WorkerAvatar";
import {
  ArrowBendUpLeft,
  CaretRight,
  ChatCircle,
  Eye,
  FileText,
  Lock,
  ShieldCheck,
} from "~/ui/icons";
import { PortraitStage } from "~/ui/motion/PortraitStage";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { ComposerSurface } from "~/ui/surfaces/ComposerSurface";

import { WorkerStatus, WorkerWorkspaceCopy } from "./WorkerDelegationCard";
import type {
  WorkerDetailQuestion,
  WorkerIdentity,
  WorkerPermissionApproval,
  WorkerResult,
  WorkerRuntimeRequest,
  WorkerStep,
} from "./workerTypes";
import "./worker.css";

interface WorkerReadOnlyViewProps extends WorkerIdentity {
  readonly onBack: () => void;
  readonly onCancel?: () => void;
  readonly onRetry?: () => void;
  readonly restrictedReason?: string;
  readonly brief?: string;
  readonly traceSummary?: string;
  readonly durationLabel?: string;
  readonly appearance?: "light" | "dark";
  readonly changeCapsuleSlot?: ReactNode;
  readonly traceSlot?: ReactNode;
  readonly steps?: readonly WorkerStep[];
  readonly requests?: readonly WorkerRuntimeRequest[];
  readonly onAnswerQuestion?: ((requestId: string, answer: string) => void) | undefined;
  readonly onOverrideQuestion?: ((requestId: string, answer: string) => void) | undefined;
  readonly onApproveRequest?: ((requestId: string) => void) | undefined;
  readonly onDenyRequest?: ((requestId: string) => void) | undefined;
  readonly result?: WorkerResult;
  readonly onOpenArtifact?: ((artifactId: string) => void) | undefined;
  readonly onBringIntoConversation?: (() => void) | undefined;
}

function WorkerAnswerForm({
  mode,
  submitting,
  onSubmit,
}: {
  readonly mode: "answer" | "override";
  readonly submitting?: boolean | undefined;
  readonly onSubmit: (answer: string) => void;
}) {
  const [answer, setAnswer] = useState("");
  const inputId = useId();
  return (
    <form
      data-slot="worker-answer-form"
      className="mt-1 grid gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        const value = answer.trim();
        if (!value || submitting) return;
        onSubmit(value);
        setAnswer("");
      }}
    >
      <label htmlFor={inputId}>
        {mode === "override" ? <T>Your override</T> : <T>Your answer</T>}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          id={inputId}
          size="compact"
          value={answer}
          onValueChange={setAnswer}
          disabled={submitting}
        />
        <Button
          type="submit"
          size="compact"
          variant="outline"
          disabled={!answer.trim() || submitting}
        >
          {mode === "override" ? <T>Save override</T> : <T>Submit answer</T>}
        </Button>
      </div>
    </form>
  );
}

function WorkerQuestion({
  request,
  onAnswerQuestion,
  onOverrideQuestion,
}: {
  readonly request: WorkerDetailQuestion;
} & Pick<WorkerReadOnlyViewProps, "onAnswerQuestion" | "onOverrideQuestion">) {
  const [overrideOpen, setOverrideOpen] = useState(false);
  const overridePanelId = useId();
  const { botAnswer, status } = request;
  const expired = status === "expired";
  const canOverride =
    !expired &&
    (status === "bot_answered" || status === "answered") &&
    Boolean(botAnswer) &&
    Boolean(onOverrideQuestion);

  return (
    <li data-slot="worker-qa-block" className="grid min-w-0 gap-2.5">
      <div className="grid gap-1">
        <div data-slot="worker-caption" className="inline-flex items-center gap-1.5">
          <ChatCircle size={14} aria-hidden="true" />
          <span>
            <T>Task detail question</T>
          </span>
        </div>
        <p data-slot="worker-qa-prompt">{request.question}</p>
      </div>
      {botAnswer && (
        <div data-slot="worker-qa-reply" className="grid gap-1.5">
          <div
            data-slot="worker-bot-attribution"
            className="inline-flex flex-wrap items-center gap-1.5"
          >
            <PortraitStage
              src={botAnswer.portraitSrc ?? null}
              size={22}
              fallbackLabel={botAnswer.botName}
              shape="soft-round"
            />
            <span>
              <T>
                Answered by <Var>{botAnswer.botName}</Var> · Not a permission grant
              </T>
            </span>
          </div>
          <p data-slot="worker-qa-prose">{botAnswer.answer}</p>
        </div>
      )}
      {request.userAnswers?.map(({ id, answer }) => (
        <div key={id} className="grid justify-items-end gap-1">
          <span data-slot="worker-caption">
            {botAnswer ? <T>Your override</T> : <T>Your answer</T>}
          </span>
          <p data-slot="worker-user-note-body">{answer}</p>
        </div>
      ))}
      {expired && (
        <p data-slot="worker-caption">
          <T>Request expired</T>
        </p>
      )}
      {status === "awaiting_bot" && (
        <p data-slot="worker-caption">
          <T>Waiting for the dispatching Bot</T>
        </p>
      )}
      {status === "awaiting_user" && !botAnswer && onAnswerQuestion && (
        <WorkerAnswerForm
          mode="answer"
          submitting={request.submitting}
          onSubmit={(answer) => onAnswerQuestion(request.id, answer)}
        />
      )}
      {canOverride && onOverrideQuestion && (
        <div className="grid justify-items-start gap-1.5">
          <button
            type="button"
            data-slot="worker-disclosure"
            aria-expanded={overrideOpen}
            aria-controls={overridePanelId}
            onClick={() => setOverrideOpen((current) => !current)}
          >
            <CaretRight size={12} aria-hidden="true" />
            <T>Add your override</T>
          </button>
          <RevealDisclosure id={overridePanelId} open={overrideOpen}>
            <WorkerAnswerForm
              mode="override"
              submitting={request.submitting}
              onSubmit={(answer) => onOverrideQuestion(request.id, answer)}
            />
          </RevealDisclosure>
        </div>
      )}
    </li>
  );
}

function WorkerApproval({
  request,
  onApproveRequest,
  onDenyRequest,
}: {
  readonly request: WorkerPermissionApproval;
} & Pick<WorkerReadOnlyViewProps, "onApproveRequest" | "onDenyRequest">) {
  const pending = request.status === "awaiting_user";
  const statusLabels = {
    awaiting_user: <T>Waiting for approval</T>,
    approved: <T>Approved</T>,
    denied: <T>Denied</T>,
    expired: <T>Request expired</T>,
  } satisfies Record<WorkerPermissionApproval["status"], ReactNode>;

  return (
    <li
      data-slot="worker-approval-card"
      data-approval={pending ? "" : undefined}
      data-status={request.status}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span data-slot="worker-approval-label" className="inline-flex items-center gap-1.5">
          <ShieldCheck size={15} aria-hidden="true" />
          {pending ? <T>Requires your approval</T> : <T>Permission request</T>}
        </span>
        <span data-slot="worker-approval-pill" data-status={request.status}>
          {statusLabels[request.status]}
        </span>
      </div>
      <div data-slot="worker-caption" className="inline-flex flex-wrap items-center gap-1.5">
        <span>{request.scope}</span>
        {request.projectName && (
          <>
            <span aria-hidden="true">·</span>
            <span>{request.projectName}</span>
          </>
        )}
      </div>
      <p data-slot="worker-qa-prose">{request.action}</p>
      {pending && (onDenyRequest || onApproveRequest) && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {onDenyRequest && (
            <Button
              size="sm"
              variant="ghost"
              disabled={request.submitting}
              onClick={() => onDenyRequest(request.id)}
            >
              <T>Deny</T>
            </Button>
          )}
          {onApproveRequest && (
            <Button
              size="sm"
              variant="default"
              disabled={request.submitting}
              onClick={() => onApproveRequest(request.id)}
            >
              <T>Approve</T>
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

export function WorkerReadOnlyView(props: WorkerReadOnlyViewProps) {
  const {
    title,
    status,
    dispatchedByName,
    responsibleBotName,
    appearance = "light",
    requests = [],
    result,
  } = props;
  const gt = useGT();
  const headingId = useId();
  const isActive =
    status === "running" ||
    status === "waiting_approval" ||
    status === "waiting_question" ||
    status === "waiting_resource";
  const canRetry = status === "failed" || status === "cancelled";
  const hasResult = status === "completed" && Boolean(result);
  const distinctResponsible = dispatchedByName !== responsibleBotName;
  const attribution = distinctResponsible ? (
    <T>
      Dispatched by <Var>{dispatchedByName}</Var> · Responsible: <Var>{responsibleBotName}</Var>
    </T>
  ) : (
    <T>
      Dispatched by <Var>{dispatchedByName}</Var>
    </T>
  );

  return (
    <section data-slot="worker-view" aria-labelledby={headingId}>
      <header data-slot="worker-view-header">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Tooltip>
            <TooltipTrigger
              render={<Button variant="ghost-muted" size="icon-sm" />}
              aria-label={gt("Back to origin")}
              onClick={props.onBack}
            >
              <ArrowBendUpLeft size={15} aria-hidden="true" />
            </TooltipTrigger>
            <TooltipPopup>
              <T>Back to origin</T>
            </TooltipPopup>
          </Tooltip>
          <WorkerAvatar
            size="sm"
            shape="circle"
            running={isActive}
            responsibleBotName={responsibleBotName}
            {...(props.responsibleBotPortraitSrc
              ? { responsibleBotPortraitSrc: props.responsibleBotPortraitSrc }
              : {})}
          />
          <h2 id={headingId} data-slot="worker-title" className="min-w-0 truncate">
            {title}
          </h2>
          <WorkerStatus status={status} />
        </div>
        {props.workspaceCopyLabel && (
          <div className="flex flex-none items-center gap-2">
            <WorkerWorkspaceCopy
              workspaceCopyLabel={props.workspaceCopyLabel}
              onOpenWorkspaceCopy={props.onOpenWorkspaceCopy}
            />
          </div>
        )}
      </header>

      <div data-slot="worker-timeline-frame">
        <div data-slot="worker-timeline">
          <div data-slot="worker-column">
            {props.restrictedReason && (
              <p data-slot="worker-restriction">
                <Lock size={14} aria-hidden="true" />
                <span>{props.restrictedReason}</span>
              </p>
            )}
            {props.brief && (
              <article data-slot="worker-brief-turn" className="grid justify-items-end gap-1">
                <div data-slot="worker-caption">
                  {distinctResponsible ? (
                    <T>
                      Delegated by <Var>{dispatchedByName}</Var> · Responsible:{" "}
                      <Var>{responsibleBotName}</Var>
                    </T>
                  ) : (
                    <T>
                      Delegated by <Var>{dispatchedByName}</Var>
                    </T>
                  )}
                </div>
                <div data-slot="worker-brief-bubble">
                  <ChatMarkdown text={props.brief} cwd={undefined} theme={appearance} />
                </div>
              </article>
            )}
            {props.traceSlot ??
              (props.steps?.length ? (
                <ConversationToolTrace
                  summary={props.traceSummary ?? gt("Work log")}
                  {...(props.durationLabel ? { durationLabel: props.durationLabel } : {})}
                  status={isActive ? "running" : status === "failed" ? "error" : "done"}
                  steps={props.steps.map((step) => ({
                    id: step.id,
                    kind: step.kind ?? "command",
                    label: step.label,
                    ...(step.detail ? { detail: step.detail } : {}),
                    ...(step.monoOutput !== undefined ? { monoOutput: step.monoOutput } : {}),
                    ...(step.status ? { status: step.status } : {}),
                  }))}
                />
              ) : null)}
            {requests.length > 0 && (
              <ul data-slot="worker-requests" className="m-0 grid list-none gap-4 p-0" role="list">
                {requests.map((request) =>
                  request.kind === "detail_question" ? (
                    <WorkerQuestion
                      key={request.id}
                      request={request}
                      onAnswerQuestion={props.onAnswerQuestion}
                      onOverrideQuestion={props.onOverrideQuestion}
                    />
                  ) : (
                    <WorkerApproval
                      key={request.id}
                      request={request}
                      onApproveRequest={props.onApproveRequest}
                      onDenyRequest={props.onDenyRequest}
                    />
                  ),
                )}
              </ul>
            )}
            {hasResult && result?.summary && (
              <div data-slot="worker-result-prose">
                <ChatMarkdown text={result.summary} cwd={undefined} theme={appearance} />
              </div>
            )}
            {hasResult && props.changeCapsuleSlot}
            {hasResult && Boolean(result?.artifacts?.length) && (
              <ul
                data-slot="worker-artifacts"
                className="m-0 flex list-none flex-wrap gap-1.5 p-0"
                role="list"
              >
                {result?.artifacts?.map((artifact) => {
                  const content = (
                    <>
                      <FileText size={13} aria-hidden="true" />
                      <span>{artifact.label}</span>
                    </>
                  );
                  return (
                    <li key={artifact.id}>
                      {props.onOpenArtifact ? (
                        <button
                          type="button"
                          data-slot="worker-artifact-chip"
                          onClick={() => props.onOpenArtifact?.(artifact.id)}
                        >
                          {content}
                        </button>
                      ) : (
                        <span data-slot="worker-artifact-chip">{content}</span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>

        <div aria-hidden="true" data-slot="worker-top-fade" data-ex-scroll-fade="" />

        <div data-slot="worker-dock">
          <ComposerSurface.Veil />
          <div data-slot="worker-readonly-bar" data-ex-glass="surface">
            <div data-slot="worker-readonly-info">
              <Eye size={15} aria-hidden="true" />
              <span data-slot="worker-notice">
                <T>Read-only Worker view</T>
              </span>
              <span aria-hidden="true">·</span>
              <p data-slot="worker-meta">{attribution}</p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button size="sm" variant="ghost" onClick={props.onBack}>
                <ArrowBendUpLeft size={14} aria-hidden="true" />
                <T>Back to origin</T>
              </Button>
              {isActive && props.onCancel && (
                <Button size="sm" variant="outline" onClick={props.onCancel}>
                  <T>Stop</T>
                </Button>
              )}
              {canRetry && props.onRetry && (
                <Button size="sm" variant="outline" onClick={props.onRetry}>
                  <T>Retry</T>
                </Button>
              )}
              {hasResult && props.onBringIntoConversation && (
                <Button size="sm" variant="default" onClick={props.onBringIntoConversation}>
                  <T>Bring into conversation</T>
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

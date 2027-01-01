import type { ProviderUserInputAnswers } from "@exodus/contracts/execution";
import { T, Var, useGT } from "gt-react";
import { useId, useState, type ReactNode, type Ref } from "react";

import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import { RuntimeUserInputForm } from "~/domains/conversation/timeline/requests/RuntimeUserInputForm";
import { ConversationToolTrace } from "~/domains/conversation/trace/ConversationToolTrace";
import { WorkerAvatar } from "~/ui/brand/WorkerAvatar";
import { ArrowBendUpLeft, CaretRight, Copy, FileText, Lock, WarningCircle } from "~/ui/icons";
import { useCopyToClipboard } from "~/ui/hooks/useCopyToClipboard";
import { toastManager } from "~/ui/layout/toast";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "~/ui/layout/alert";
import { Skeleton } from "~/ui/layout/skeleton";
import { PortraitStage } from "~/ui/motion/PortraitStage";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Button, InlineButton } from "~/ui/primitives/button";

import { WorkerStatus, WorkerWorkspaceCopy } from "./WorkerDelegationCard";
import type {
  WorkerDetailQuestion,
  WorkerIdentity,
  WorkerLocation,
  WorkerPermissionApproval,
  WorkerReadOnlyBanners,
  WorkerReadOnlyState,
  WorkerResult,
  WorkerRuntimeRequest,
  WorkerStep,
} from "./workerTypes";
import "./worker.css";

export interface WorkerReadOnlyViewProps extends Partial<WorkerIdentity> {
  readonly location?: WorkerLocation;
  readonly state?: WorkerReadOnlyState | undefined;
  readonly stateMessage?: string | undefined;
  readonly banners?: WorkerReadOnlyBanners | undefined;
  readonly containerRef?: Ref<HTMLElement> | undefined;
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
  readonly onAnswerQuestion?:
    | ((requestId: string, answers: ProviderUserInputAnswers) => Promise<boolean> | boolean | void)
    | undefined;
  readonly onOverrideQuestion?:
    | ((requestId: string, answers: ProviderUserInputAnswers) => Promise<boolean> | boolean | void)
    | undefined;
  readonly onApproveRequest?: ((requestId: string, once?: boolean) => void) | undefined;
  readonly onDenyRequest?: ((requestId: string) => void) | undefined;
  readonly result?: WorkerResult;
  readonly onOpenArtifact?: ((artifactId: string) => void) | undefined;
  readonly onBringIntoConversation?: (() => void) | undefined;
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
  const gt = useGT();
  const expired = status === "expired";
  const canOverride =
    request.questions.length > 0 &&
    !expired &&
    (status === "bot_answered" || status === "answered") &&
    Boolean(botAnswer) &&
    Boolean(onOverrideQuestion);

  return (
    <li data-slot="worker-qa-block" className="grid min-w-0 gap-2.5">
      <div className="grid gap-1">
        <div data-slot="worker-caption">
          <T>Task detail question</T>
        </div>
        {request.questions.length === 0 ? (
          <p data-slot="worker-qa-prompt">
            <T>Worker requested additional details</T>
          </p>
        ) : status !== "awaiting_user" || !onAnswerQuestion ? (
          request.questions.map((question) => (
            <p key={question.id} data-slot="worker-qa-prompt">
              {question.question}
            </p>
          ))
        ) : null}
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
      {request.questions.length > 0 &&
        status === "awaiting_user" &&
        !botAnswer &&
        onAnswerQuestion && (
          <RuntimeUserInputForm
            item={{ questions: request.questions, title: request.title ?? null }}
            heading={gt("Your answer")}
            requireNonBlankAnswer
            onSubmitAnswers={(answers) => onAnswerQuestion(request.id, answers)}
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
            <RuntimeUserInputForm
              item={{ questions: request.questions, title: request.title ?? null }}
              heading={gt("Your override")}
              requireNonBlankAnswer
              onSubmitAnswers={(answers) => onOverrideQuestion(request.id, answers)}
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
      <div data-slot="worker-approval-head">
        <span data-slot="worker-approval-label">
          {pending ? <T>Requires your approval</T> : <T>Permission request</T>}
        </span>
        <span data-slot="worker-approval-pill" data-status={request.status}>
          {statusLabels[request.status]}
        </span>
      </div>
      <div data-slot="worker-approval-well">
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
        {request.projectDecision && (
          <p data-slot="worker-caption">
            {request.projectDecision.access === "work" ? (
              <T>Allow edits and commands</T>
            ) : (
              <T>Read-only</T>
            )}
          </p>
        )}
      </div>
      {pending && request.decisionReceipt === "confirmed" && (
        <p data-slot="worker-caption">
          <T>Saved</T>
        </p>
      )}
      {pending && request.decisionReceipt === "unconfirmed" && onApproveRequest && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <p data-slot="worker-caption" role="status">
            <T>Decision not yet confirmed.</T>
          </p>
          <Button
            size="xs"
            variant="secondary"
            disabled={request.submitting}
            onClick={() => onApproveRequest(request.id)}
          >
            <T>Check and retry original request</T>
          </Button>
        </div>
      )}
      {pending && request.decisionReceipt === undefined && (onDenyRequest || onApproveRequest) && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {onDenyRequest && (
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={request.submitting}
              onClick={() => onDenyRequest(request.id)}
            >
              <T>Deny</T>
            </Button>
          )}
          {onApproveRequest && request.projectDecision?.allowOnce && (
            <Button
              size="xs"
              variant="secondary"
              disabled={request.submitting}
              onClick={() => onApproveRequest(request.id, true)}
            >
              <T>Allow once</T>
            </Button>
          )}
          {onApproveRequest && (
            <Button
              size="xs"
              variant="default"
              disabled={request.submitting}
              onClick={() => onApproveRequest(request.id)}
            >
              {request.projectDecision ? <T>Allow for project</T> : <T>Approve</T>}
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

function WorkerStateView({
  state,
  stateMessage,
  containerRef,
  onBack,
}: {
  readonly state: Exclude<WorkerReadOnlyState, "ready">;
  readonly stateMessage?: string | undefined;
  readonly containerRef?: Ref<HTMLElement> | undefined;
  readonly onBack: () => void;
}) {
  return (
    <section
      ref={containerRef}
      data-slot="worker-view"
      data-state={state}
      aria-busy={state === "loading" ? "true" : undefined}
    >
      <div data-slot="worker-state-header">
        <Button size="sm" variant="ghost-muted" onClick={onBack}>
          <ArrowBendUpLeft size={14} aria-hidden="true" />
          <T>Back to origin</T>
        </Button>
      </div>
      {state === "loading" && (
        <div data-slot="worker-state" role="status">
          {stateMessage ?? <T>Loading Worker details…</T>}
          <Skeleton className="h-16 w-full" />
        </div>
      )}
      {state === "error" && (
        <div data-slot="worker-state" role="alert">
          {stateMessage ?? <T>Unable to load this Worker right now.</T>}
        </div>
      )}
      {state === "missing" && (
        <div data-slot="worker-state">
          {stateMessage ?? <T>This Worker is no longer available.</T>}
        </div>
      )}
    </section>
  );
}

function WorkerTopBanners({
  banners,
  onCancel,
}: {
  readonly banners: WorkerReadOnlyBanners;
  readonly onCancel?: (() => void) | undefined;
}) {
  const hasBanners = Boolean(
    banners.waitingResourceNotice ||
    banners.unknownOutcomeNotice ||
    (banners.showCancelAction && onCancel) ||
    banners.actionError ||
    banners.actionStatus,
  );
  if (!hasBanners) return null;
  return (
    <div data-slot="worker-banners">
      {banners.waitingResourceNotice && (
        <Alert variant="warning" data-slot="worker-resource-wait-notice">
          <AlertTitle>
            <T>Waiting for host physical resources</T>
          </AlertTitle>
          <AlertDescription>{banners.waitingResourceNotice}</AlertDescription>
        </Alert>
      )}
      {banners.unknownOutcomeNotice && (
        <Alert variant="subtle" data-slot="worker-unknown-outcome-notice">
          <AlertDescription>{banners.unknownOutcomeNotice}</AlertDescription>
          {banners.showCancelAction && onCancel && (
            <AlertAction>
              <Button size="sm" variant="secondary" onClick={onCancel}>
                <T>Cancel Worker</T>
              </Button>
            </AlertAction>
          )}
        </Alert>
      )}
      {!banners.unknownOutcomeNotice && banners.showCancelAction && onCancel && (
        <div data-slot="worker-notice-actions">
          <Button size="sm" variant="secondary" onClick={onCancel}>
            <T>Cancel Worker</T>
          </Button>
        </div>
      )}
      {banners.actionError && (
        <Alert variant="error">
          <WarningCircle size={16} aria-hidden="true" />
          <AlertDescription>{banners.actionError}</AlertDescription>
        </Alert>
      )}
      {banners.actionStatus && (
        <p data-slot="worker-feedback" role="status">
          {banners.actionStatus}
        </p>
      )}
    </div>
  );
}

function WorkerSuggestionCopy({ summary }: { readonly summary: string }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: (error) => toastManager.add({ type: "error", title: error.message }),
  });
  return (
    <div className="flex justify-end">
      <InlineButton tone="muted" touchTarget="padded" onClick={() => copyToClipboard(summary)}>
        <Copy size={12} aria-hidden="true" />
        {isCopied ? <T>Copied!</T> : <T>Copy suggestion</T>}
      </InlineButton>
    </div>
  );
}

export function WorkerReadOnlyView({
  location,
  state = "ready",
  stateMessage,
  containerRef,
  title = "",
  status = "unknown",
  dispatchedByName = "",
  responsibleBotName = "",
  modelLabel,
  appearance = "light",
  workspaceCopyLabel,
  onOpenWorkspaceCopy,
  banners,
  restrictedReason,
  brief,
  traceSlot,
  steps,
  traceSummary,
  durationLabel,
  requests = [],
  result,
  changeCapsuleSlot,
  onAnswerQuestion,
  onOverrideQuestion,
  onApproveRequest,
  onDenyRequest,
  onOpenArtifact,
  onBack,
  onCancel,
  onRetry,
  onBringIntoConversation,
}: WorkerReadOnlyViewProps) {
  const gt = useGT();
  const headingId = useId();
  if (state !== "ready") {
    return (
      <WorkerStateView
        state={state}
        stateMessage={stateMessage}
        containerRef={containerRef}
        onBack={onBack}
      />
    );
  }
  const isActive =
    status === "running" ||
    status === "waiting_approval" ||
    status === "waiting_question" ||
    status === "waiting_resource";
  const canRetry = status === "failed" || status === "cancelled";
  const hasResult = (status === "completed" || status === "failed") && Boolean(result);
  const hasUnknownNotice = status === "unknown" && Boolean(banners?.unknownOutcomeNotice);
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
    <section ref={containerRef} data-slot="worker-view" aria-labelledby={headingId}>
      <header data-slot="worker-view-header">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Tooltip>
            <TooltipTrigger
              render={<Button variant="ghost-muted" size="icon-sm" />}
              aria-label={gt("Back to origin")}
              onClick={onBack}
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
            model={modelLabel}
            responsibleBotName={responsibleBotName}
          />
          <h2 id={headingId} data-slot="worker-title" className="min-w-0 truncate">
            {title}
          </h2>
          {!hasUnknownNotice && <WorkerStatus status={status} />}
        </div>
        {workspaceCopyLabel && (
          <div className="flex flex-none items-center gap-2">
            <WorkerWorkspaceCopy
              workspaceCopyLabel={workspaceCopyLabel}
              onOpenWorkspaceCopy={onOpenWorkspaceCopy}
            />
          </div>
        )}
      </header>

      {banners ? <WorkerTopBanners banners={banners} onCancel={onCancel} /> : null}

      <div data-slot="worker-timeline-frame">
        <div data-slot="worker-timeline">
          <div data-slot="worker-column">
            {restrictedReason && (
              <p data-slot="worker-restriction">
                <Lock size={14} aria-hidden="true" />
                <span>{restrictedReason}</span>
              </p>
            )}
            {brief && (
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
                  <ChatMarkdown text={brief} cwd={undefined} theme={appearance} />
                </div>
              </article>
            )}
            {location && (
              <dl data-slot="worker-location">
                <dt>{gt("Target host")}</dt>
                <dd>
                  <bdi>{location.targetHost}</bdi>
                </dd>
                {location.acceptedCwd !== undefined && (
                  <>
                    <dt>{gt("Accepted directory")}</dt>
                    <dd>
                      <bdi>{location.acceptedCwd ?? gt("Unknown")}</bdi>
                    </dd>
                  </>
                )}
                <dt>{gt("Started in")}</dt>
                <dd>
                  {location.startedIn ? (
                    <>
                      <bdi>{location.startedIn.host}</bdi> · <bdi>{location.startedIn.cwd}</bdi>
                    </>
                  ) : (
                    gt("Unknown")
                  )}
                </dd>
              </dl>
            )}
            {traceSlot ??
              (steps?.length ? (
                <ConversationToolTrace
                  summary={traceSummary ?? gt("Work log")}
                  {...(durationLabel ? { durationLabel } : {})}
                  status={
                    isActive
                      ? "running"
                      : status === "failed"
                        ? "error"
                        : status === "completed"
                          ? "done"
                          : "neutral"
                  }
                  steps={steps.map((step) => ({
                    id: step.id,
                    kind: step.kind ?? "command",
                    label: step.label,
                    ...(step.executionLocation
                      ? { executionLocation: step.executionLocation }
                      : {}),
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
                      onAnswerQuestion={onAnswerQuestion}
                      onOverrideQuestion={onOverrideQuestion}
                    />
                  ) : (
                    <WorkerApproval
                      key={request.id}
                      request={request}
                      onApproveRequest={onApproveRequest}
                      onDenyRequest={onDenyRequest}
                    />
                  ),
                )}
              </ul>
            )}
            {!traceSlot &&
              !steps?.length &&
              requests.length === 0 &&
              !hasResult &&
              !hasUnknownNotice && (
                <p data-slot="worker-caption" role="status">
                  {status === "waiting_resource" ? (
                    <T>Waiting for host resources before starting…</T>
                  ) : status === "waiting_approval" ? (
                    <T>Waiting for approval to proceed…</T>
                  ) : status === "waiting_question" ? (
                    <T>Waiting for an answer before continuing…</T>
                  ) : status === "running" ? (
                    <T>Worker is running. Waiting for the first step…</T>
                  ) : status === "unknown" ? (
                    <T>Worker outcome is unknown. Check status before retrying.</T>
                  ) : status === "failed" || status === "cancelled" ? (
                    <T>No execution steps were recorded before this run stopped.</T>
                  ) : (
                    <T>No execution steps recorded yet.</T>
                  )}
                </p>
              )}
            {hasResult && result?.summary && (
              <div data-slot="worker-result-prose">
                <ChatMarkdown text={result.summary} cwd={undefined} theme={appearance} />
                {status === "completed" && result.canCopySuggestion && (
                  <WorkerSuggestionCopy key={result.summary} summary={result.summary} />
                )}
              </div>
            )}
            {hasResult && changeCapsuleSlot}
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
                      {onOpenArtifact ? (
                        <button
                          type="button"
                          data-slot="worker-artifact-chip"
                          onClick={() => onOpenArtifact(artifact.id)}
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

        <div data-slot="worker-dock">
          <div data-slot="worker-readonly-bar">
            <div data-slot="worker-readonly-info">
              <span data-slot="worker-notice">
                <T>Read-only Worker view</T>
              </span>
              <span aria-hidden="true">·</span>
              <p data-slot="worker-meta">{attribution}</p>
            </div>
            <div data-slot="worker-readonly-actions">
              <InlineButton tone="muted" touchTarget="padded" onClick={onBack}>
                <ArrowBendUpLeft size={12} aria-hidden="true" />
                <T>Back to origin</T>
              </InlineButton>
              {isActive && onCancel && (
                <InlineButton tone="default" touchTarget="padded" onClick={onCancel}>
                  <T>Stop</T>
                </InlineButton>
              )}
              {canRetry && onRetry && (
                <InlineButton data-primary="" touchTarget="padded" onClick={onRetry}>
                  <T>Retry</T>
                </InlineButton>
              )}
              {hasResult && onBringIntoConversation && (
                <InlineButton
                  data-primary=""
                  touchTarget="padded"
                  onClick={onBringIntoConversation}
                >
                  <T>Bring into conversation</T>
                </InlineButton>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

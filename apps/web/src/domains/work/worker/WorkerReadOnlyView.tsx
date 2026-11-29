import { T, Var, useGT } from "gt-react";
import { useId, useState, type ReactNode } from "react";

import { WorkerAvatar } from "~/ui/brand/WorkerAvatar";
import {
  ArrowBendUpLeft,
  CaretRight,
  Eye,
  FileText,
  Info,
  ShieldCheck,
  Stop,
  User,
} from "~/ui/icons";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/ui/layout/collapsible";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";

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
      <div data-slot="worker-actions">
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
  const gt = useGT();
  const { botAnswer, status } = request;
  const expired = status === "expired";

  return (
    <li data-slot="worker-request">
      <h4>
        <T>Task detail question</T>
      </h4>
      <p>{request.question}</p>
      {botAnswer && (
        <div data-slot="worker-answer">
          <div data-slot="worker-bot-attribution">
            <span data-slot="worker-bot-portrait" aria-hidden="true">
              {botAnswer.portraitSrc ? (
                <img src={botAnswer.portraitSrc} alt="" />
              ) : (
                <User size={12} />
              )}
            </span>
            <span>
              {gt("Answered by {name} · Not a permission grant", { name: botAnswer.botName })}
            </span>
          </div>
          <p>{botAnswer.answer}</p>
        </div>
      )}
      {request.userAnswers?.map(({ id, answer }) => (
        <div data-slot="worker-answer" key={id}>
          <div data-slot="worker-meta">{botAnswer ? <T>Your override</T> : <T>Your answer</T>}</div>
          <p>{answer}</p>
        </div>
      ))}
      {expired && (
        <p data-slot="worker-meta">
          <T>Request expired</T>
        </p>
      )}
      {status === "awaiting_bot" && (
        <p data-slot="worker-meta">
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
      {!expired && botAnswer && onOverrideQuestion && (
        <Collapsible>
          <CollapsibleTrigger data-slot="worker-disclosure">
            <CaretRight size={12} aria-hidden="true" />
            <T>Add your override</T>
          </CollapsibleTrigger>
          <CollapsiblePanel animate={false}>
            <WorkerAnswerForm
              mode="override"
              submitting={request.submitting}
              onSubmit={(answer) => onOverrideQuestion(request.id, answer)}
            />
          </CollapsiblePanel>
        </Collapsible>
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
  return (
    <li data-slot="worker-request" data-approval={pending || undefined}>
      <h4 data-slot="worker-approval-label">
        <ShieldCheck size={16} aria-hidden="true" />
        {pending ? <T>Requires your approval</T> : <T>Permission request</T>}
      </h4>
      <dl>
        <dt>
          <T>Scope</T>
        </dt>
        <dd>{request.scope}</dd>
        {request.projectName && (
          <>
            <dt>
              <T>Project</T>
            </dt>
            <dd>{request.projectName}</dd>
          </>
        )}
        <dt>
          <T>Action</T>
        </dt>
        <dd>{request.action}</dd>
      </dl>
      {pending ? (
        <div data-slot="worker-actions">
          {onApproveRequest && (
            <Button
              size="compact"
              variant="outline"
              disabled={request.submitting}
              onClick={() => onApproveRequest(request.id)}
            >
              <T>Approve</T>
            </Button>
          )}
          {onDenyRequest && (
            <Button
              size="compact"
              variant="ghost-muted"
              disabled={request.submitting}
              onClick={() => onDenyRequest(request.id)}
            >
              <T>Deny</T>
            </Button>
          )}
        </div>
      ) : (
        <p data-slot="worker-meta">
          {request.status === "approved" && <T>Approved</T>}
          {request.status === "denied" && <T>Denied</T>}
          {request.status === "expired" && <T>Request expired</T>}
        </p>
      )}
    </li>
  );
}

function WorkerTrace({ steps }: { readonly steps: readonly WorkerStep[] }) {
  return (
    <Collapsible>
      <CollapsibleTrigger data-slot="worker-disclosure">
        <CaretRight size={12} aria-hidden="true" />
        <T>Work log</T>
      </CollapsibleTrigger>
      <CollapsiblePanel animate={false}>
        <ol data-slot="worker-steps" role="list">
          {steps.map((step) => (
            <li key={step.id}>
              <span>{step.label}</span>
              {step.detail && <p data-slot="worker-meta">{step.detail}</p>}
              {step.monoOutput !== undefined && (
                <pre>
                  <code>{step.monoOutput}</code>
                </pre>
              )}
            </li>
          ))}
        </ol>
      </CollapsiblePanel>
    </Collapsible>
  );
}

function WorkerOutcome({
  result,
  onOpenArtifact,
  onBringIntoConversation,
}: {
  readonly result: WorkerResult;
} & Pick<WorkerReadOnlyViewProps, "onOpenArtifact" | "onBringIntoConversation">) {
  return (
    <section data-slot="worker-section">
      <h3>
        <T>Result</T>
      </h3>
      {result.summary && <p>{result.summary}</p>}
      {Boolean(result.artifacts?.length) && (
        <ul data-slot="worker-artifacts" role="list">
          {result.artifacts?.map((artifact) => (
            <li key={artifact.id}>
              {onOpenArtifact ? (
                <Button
                  variant="secondary"
                  size="sm-multiline"
                  onClick={() => onOpenArtifact(artifact.id)}
                >
                  <FileText aria-hidden="true" />
                  {artifact.label}
                </Button>
              ) : (
                <span data-slot="worker-copy">
                  <FileText size={14} aria-hidden="true" />
                  {artifact.label}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {onBringIntoConversation && (
        <div>
          <Button size="compact" variant="outline" onClick={onBringIntoConversation}>
            <T>Bring into conversation</T>
          </Button>
        </div>
      )}
    </section>
  );
}

export function WorkerReadOnlyView({
  title,
  status,
  dispatchedByName,
  responsibleBotName,
  responsibleBotPortraitSrc,
  workspaceCopyLabel,
  onOpenWorkspaceCopy,
  onBack,
  onCancel,
  onRetry,
  restrictedReason,
  traceSlot,
  steps,
  requests = [],
  onAnswerQuestion,
  onOverrideQuestion,
  onApproveRequest,
  onDenyRequest,
  result,
  onOpenArtifact,
  onBringIntoConversation,
}: WorkerReadOnlyViewProps) {
  const gt = useGT();
  const headingId = useId();
  const canStop =
    status === "running" ||
    status === "waiting_approval" ||
    status === "waiting_question" ||
    status === "waiting_resource";
  return (
    <section data-slot="worker-view" aria-labelledby={headingId}>
      <header data-slot="worker-view-header">
        <Button variant="ghost-muted" size="compact" onClick={onBack}>
          <ArrowBendUpLeft aria-hidden="true" />
          <T>Back to conversation</T>
        </Button>
        <div data-slot="worker-view-identity">
          <WorkerAvatar
            size="md"
            running={status === "running"}
            responsibleBotName={responsibleBotName}
            {...(responsibleBotPortraitSrc ? { responsibleBotPortraitSrc } : {})}
          />
          <div>
            <div data-slot="worker-identity-line">
              <h2 id={headingId} data-slot="worker-title">
                {title}
              </h2>
              <WorkerStatus status={status} />
            </div>
            <p data-slot="worker-meta">
              {dispatchedByName === responsibleBotName ? (
                <T>
                  Dispatched by <Var>{dispatchedByName}</Var>
                </T>
              ) : (
                gt("Dispatched by {dispatcher} · Responsible: {responsible}", {
                  dispatcher: dispatchedByName,
                  responsible: responsibleBotName,
                })
              )}
            </p>
          </div>
        </div>
        <div data-slot="worker-actions">
          <WorkerWorkspaceCopy
            workspaceCopyLabel={workspaceCopyLabel}
            onOpenWorkspaceCopy={onOpenWorkspaceCopy}
          />
          {canStop && onCancel && (
            <Button variant="ghost-destructive" size="compact" onClick={onCancel}>
              <Stop aria-hidden="true" />
              <T>Stop</T>
            </Button>
          )}
          {(status === "failed" || status === "cancelled") && onRetry && (
            <Button variant="outline" size="compact" onClick={onRetry}>
              <T>Retry</T>
            </Button>
          )}
        </div>
      </header>

      <p data-slot="worker-notice">
        <Eye size={14} aria-hidden="true" />
        <T>Read-only Worker view</T>
      </p>
      {restrictedReason && (
        <p data-slot="worker-restriction">
          <Info size={14} aria-hidden="true" />
          {restrictedReason}
        </p>
      )}
      {traceSlot ?? (steps?.length ? <WorkerTrace steps={steps} /> : null)}
      {requests.length > 0 && (
        <section data-slot="worker-section">
          <h3>
            <T>Runtime requests</T>
          </h3>
          <ul data-slot="worker-requests" role="list">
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
        </section>
      )}
      {status === "completed" && result && (
        <WorkerOutcome
          result={result}
          onOpenArtifact={onOpenArtifact}
          onBringIntoConversation={onBringIntoConversation}
        />
      )}
    </section>
  );
}

import {
  buildPendingUserInputAnswers,
  isPendingUserInputOptionSelected,
  seedUserInputDraftAnswers,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
  type ThreadPendingUserInput,
  type PendingUserInputDraftAnswer,
} from "@exodus/client-runtime/execution";
import type { WorkRuntimeRequestResponse } from "@exodus/contracts/work";
import { readWorkflowQuestion } from "@exodus/client-runtime/workflow";
import { T, useGT, Var } from "gt-react";
import { useId, useRef, useState, type RefObject } from "react";

import {
  ApprovalDescription,
  ApprovalChoices,
} from "~/domains/interaction/approval/ApprovalPrompt";
import { newExodusRequestId } from "~/environments/exodus";
import { ExtensionInstallCard } from "~/domains/conversation/rich-content/registry/RichContentHost";
import { Button } from "~/ui/primitives/button";
import { Textarea } from "~/ui/primitives/textarea";
import {
  buildAttentionCommand,
  type AttentionActionContext,
  type AttentionResponse,
  type AttentionRow,
  type DispatchAttentionCommand,
} from "./attentionController";
import "./attention.css";

export type OpenAttentionSource = (row: AttentionRow) => boolean | void;

type AttentionSubmissionStatus = "idle" | "submitting" | "committed" | "error";

async function submitAttentionResponse(
  row: AttentionRow,
  response: AttentionResponse,
  dispatch: DispatchAttentionCommand,
  submitting: RefObject<boolean>,
  setStatus: (status: AttentionSubmissionStatus) => void,
) {
  if (submitting.current) return;
  submitting.current = true;
  setStatus("submitting");
  try {
    const command = buildAttentionCommand(row, newExodusRequestId(), response);
    setStatus(command && (await dispatch(command)) ? "committed" : "error");
  } catch {
    setStatus("error");
  } finally {
    submitting.current = false;
  }
}

export function AttentionItemActions({
  row,
  dispatch,
  onOpenSource,
}: {
  readonly row: AttentionRow;
  readonly dispatch: DispatchAttentionCommand;
  readonly onOpenSource?: OpenAttentionSource | undefined;
}) {
  const gt = useGT();
  const [status, setStatus] = useState<AttentionSubmissionStatus>("idle");
  const submitting = useRef(false);
  const disabled = status === "submitting" || status === "committed";
  const action = row.action;

  function submit(response: AttentionResponse) {
    if (!disabled) void submitAttentionResponse(row, response, dispatch, submitting, setStatus);
  }

  return (
    <div data-slot="attention-controls">
      {action?.kind === "extension-install" && <ExtensionInstallCard {...action.request} />}
      {action?.kind === "composer" && (
        <>
          <p>
            <T>The Host may already have received this request. Retry with its original ID.</T>
          </p>
          <code>{action.request.requestId}</code>
          <Button
            size="compact"
            onClick={() => void dispatch({ channel: "composer", request: action.request })}
          >
            <T>Check and retry original request</T>
          </Button>
        </>
      )}
      {action?.kind === "approval" && <ApprovalDescription request={action.request} />}
      {action?.kind === "host-grant" && (
        <p>
          <T>Remote host access</T> · {row.item.detail}
        </p>
      )}
      {action?.kind === "project-grant" && (
        <>
          <p>
            {action.request.requestedAccess === "work" ? (
              <T>Editing and commands</T>
            ) : (
              <T>Read-only</T>
            )}{" "}
            ·{" "}
            <T>
              Project <Var>{action.request.requestedWorkspaceRoot ?? action.request.projectId}</Var>
            </T>
          </p>
          <p className="text-xs text-(--ex-text-muted)">
            {(action.request.requestedAccess ?? "read") === "read"
              ? gt("Allow the Bot to read and search files in this project.")
              : gt(
                  "Allow the Bot to read and edit files in this project. Some actions still need separate approval.",
                )}
          </p>
          {action.request.reason && (
            <p className="whitespace-pre-wrap break-words">{action.request.reason}</p>
          )}
        </>
      )}
      {row.item.waitingReason === "failed" && (
        <p>
          <T>Work failed.</T>
        </p>
      )}
      {row.item.waitingReason === "unknown_outcome" && (
        <p>
          <T>The work outcome is being reconciled.</T>
        </p>
      )}
      {action?.kind === "question" && (
        <QuestionForm request={action.request} disabled={disabled} submit={submit} />
      )}
      {action?.kind === "workflow-question" && row.item.detail && <p>{row.item.detail}</p>}
      <div data-slot="attention-buttons">
        {action && <DecisionButtons action={action} disabled={disabled} submit={submit} />}
        {onOpenSource && row.item.target.kind !== "attention" && (
          <Button onClick={() => onOpenSource(row)} size="compact" variant="ghost-muted">
            <T>Go to source</T>
          </Button>
        )}
      </div>
      {status === "submitting" && (
        <p role="status">
          <T>Waiting for server confirmation…</T>
        </p>
      )}
      {status === "committed" && (
        <p role="status">
          {action?.kind === "workflow-question" ? (
            <T>Waiting for the workflow to update…</T>
          ) : (
            <T>Confirmed. Waiting for the update…</T>
          )}
        </p>
      )}
      {status === "error" && (
        <p role="alert">
          <T>The response could not be confirmed.</T>
        </p>
      )}
    </div>
  );
}

interface DecisionProps {
  readonly disabled: boolean;
  readonly submit: (response: AttentionResponse) => void;
}

function DecisionButtons({
  action,
  disabled,
  submit,
}: DecisionProps & {
  readonly action: AttentionActionContext;
}) {
  switch (action.kind) {
    case "extension-install":
    case "composer":
    case "question":
      return null;
    case "workflow-question": {
      const choices = [...new Set(readWorkflowQuestion(action.question).choices)];
      return choices.length === 0 ? (
        <p>
          <T>No answer choices are available.</T>
        </p>
      ) : (
        choices.map((choice) => (
          <Button
            key={choice}
            disabled={disabled || !action.canAnswer}
            size="compact"
            variant="secondary"
            onClick={() => submit({ kind: "workflow-answer", choice })}
          >
            {choice}
          </Button>
        ))
      );
    }
    case "approval":
      return (
        <ApprovalChoices
          request={action.request}
          disabled={disabled}
          onChoose={(decision) => submit({ kind: "approval", decision })}
        />
      );
    case "host-grant":
    case "project-grant":
      return (
        <>
          {action.kind === "project-grant" &&
            action.request.operation &&
            !action.request.approvalScope &&
            action.request.projectId &&
            action.request.requestedAccess === "work" && (
              <Button
                disabled={disabled}
                onClick={() => submit({ kind: "approve", once: true })}
                size="compact"
              >
                <T>Allow once</T>
              </Button>
            )}
          <Button disabled={disabled} onClick={() => submit({ kind: "approve" })} size="compact">
            {action.kind === "project-grant" && action.request.operation ? (
              <T>Allow for project</T>
            ) : (
              <T>Approve</T>
            )}
          </Button>
          <Button
            disabled={disabled}
            onClick={() => submit({ kind: "deny" })}
            size="compact"
            variant="secondary"
          >
            <T>Deny</T>
          </Button>
        </>
      );
    case "automation":
      return <AutomationDecisionButtons action={action} disabled={disabled} submit={submit} />;
    case "work":
      return (
        <>
          {action.canRetry && (
            <Button disabled={disabled} onClick={() => submit({ kind: "retry" })} size="compact">
              <T>Retry work</T>
            </Button>
          )}
          <Button
            disabled={disabled}
            onClick={() => submit({ kind: "cancel" })}
            size="compact"
            variant="secondary"
          >
            <T>Cancel work</T>
          </Button>
        </>
      );
  }
}

function AutomationDecisionButtons({
  action,
  disabled,
  submit,
}: DecisionProps & {
  readonly action: Extract<AttentionActionContext, { kind: "automation" }>;
}) {
  const gt = useGT();
  const [selectedId, setSelectedId] = useState("");
  const { grants } = action;
  const grant =
    grants.length === 1 ? grants[0] : grants.find((candidate) => candidate.grantId === selectedId);
  return (
    <>
      {grants.length > 1 && (
        <select
          aria-label={gt("Automation grant")}
          disabled={disabled}
          value={selectedId}
          onChange={(event) => setSelectedId(event.currentTarget.value)}
        >
          <option value="">{gt("Select an automation grant")}</option>
          {grants.map((candidate) => (
            <option key={candidate.grantId} value={candidate.grantId}>
              {candidate.grantId}
            </option>
          ))}
        </select>
      )}
      {grant && (
        <Button
          disabled={disabled}
          onClick={() => submit({ kind: "confirm-automation", grant })}
          size="compact"
        >
          <T>Approve</T>
        </Button>
      )}
      <Button
        disabled={disabled}
        onClick={() => submit({ kind: "deny" })}
        size="compact"
        variant="secondary"
      >
        <T>Deny</T>
      </Button>
      {grants.length === 0 && (
        <p>
          <T>An automation grant is required to approve this proposal.</T>
        </p>
      )}
    </>
  );
}

function QuestionForm({
  request,
  disabled,
  submit,
}: {
  readonly request: ThreadPendingUserInput;
  readonly disabled: boolean;
  readonly submit: (response: Extract<WorkRuntimeRequestResponse, { kind: "user_input" }>) => void;
}) {
  const gt = useGT();
  const formId = useId();
  const [drafts, setDrafts] = useState(() =>
    seedUserInputDraftAnswers<PendingUserInputDraftAnswer>(request.questions, {}),
  );
  const answers = buildPendingUserInputAnswers(request.questions, drafts);
  return (
    <form
      data-slot="attention-question"
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled && answers !== null) submit({ kind: "user_input", answers });
      }}
    >
      {request.questions.map((question) => (
        <fieldset key={question.id} disabled={disabled}>
          <legend>{question.question}</legend>
          {question.options.map((option) => {
            const value = option.value ?? option.label;
            return (
              <label key={value}>
                <input
                  type={question.multiSelect ? "checkbox" : "radio"}
                  name={`${formId}-${question.id}`}
                  checked={isPendingUserInputOptionSelected(question, drafts[question.id], value)}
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
                  {option.description && <small>{option.description}</small>}
                </span>
              </label>
            );
          })}
          {question.allowCustomAnswer !== false && (
            <Textarea
              aria-label={gt("Answer to {question}", { question: question.question })}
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
          )}
        </fieldset>
      ))}
      <Button disabled={disabled || answers === null} size="compact" type="submit">
        <T>Send answer</T>
      </Button>
    </form>
  );
}

import { WorkflowGraph } from "./WorkflowGraph";
import { recordedWorkflowLanes, workflowDisplayTitle, type RecordedLane } from "./workflowLanes";
import { Robot, Clock, User, Wrench } from "~/ui/icons";
import { readWorkflowQuestion } from "@exodus/client-runtime/workflow";
import { AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type {
  WorkflowQuestion,
  WorkflowRun,
  WorkflowRunStatus,
  WorkflowStep,
} from "@exodus/contracts/workflow";
import { T, Var, useGT, useLocale, useMessages } from "gt-react";
import type { Json } from "effect/Schema";
import { useState } from "react";

import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import { serverEnvironment } from "~/environments/server";
import { useEnvironmentScope } from "~/environments/access";
import { useAtomCommand } from "~/rpc/atomHooks";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { useWorkbenchMutation, WorkbenchQueryFeedback } from "../WorkbenchControls";
import { WorkflowConfirmation } from "./WorkflowConfirmation";

const statusBadges = {
  running: { variant: "info", label: <T>Running</T> },
  waiting: { variant: "warning", label: <T>Waiting</T> },
  paused: { variant: "warning", label: <T>Paused</T> },
  completed: { variant: "success", label: <T>Completed</T> },
  stopped: { variant: "secondary", label: <T>Stopped</T> },
  skipped: { variant: "secondary", label: <T>Skipped</T> },
  cancelled: { variant: "secondary", label: <T>Cancelled</T> },
  failed: { variant: "error", label: <T>Failed</T> },
} as const;

export function WorkflowRunStatusBadge({
  status,
}: {
  readonly status: WorkflowRunStatus | WorkflowStep["status"];
}) {
  const badge = statusBadges[status];
  return <Badge variant={badge.variant}>{badge.label}</Badge>;
}

function ResultValue({ value }: { readonly value: Json }) {
  return (
    <pre className="max-h-72 overflow-auto whitespace-pre-wrap wrap-anywhere text-xs">
      {typeof value === "string" ? value : JSON.stringify(value, null, 2)}
    </pre>
  );
}

const laneIcons = { agent: Robot, wait: Clock, sleep: Clock, ask: User, step: Wrench } as const;
function WorkflowStepDetails({
  lane,
  locale,
}: {
  readonly lane: RecordedLane;
  readonly locale: string;
}) {
  const { step, offset, span, durationMs, open } = lane;
  const Icon = laneIcons[step.kind];
  const seconds = durationMs === null ? null : durationMs / 1000;
  return (
    <li data-slot="workflow-lane-row" data-status={step.status}>
      <div data-slot="workflow-lane-heading">
        <span data-slot="workflow-lane-icon">
          <Icon size={16} aria-hidden="true" />
        </span>
        <h4>{step.name}</h4>
        <WorkflowRunStatusBadge status={step.status} />
        {step.attempts > 1 && (
          <span data-slot="workflow-lane-attempts">
            <T>
              <Var>{step.attempts}</Var> attempts
            </T>
          </span>
        )}
      </div>
      <div
        data-slot="workflow-lane-track"
        data-open={open || undefined}
        data-known={offset !== null}
      >
        {offset !== null && span !== null ? (
          <i
            aria-hidden="true"
            style={{
              insetInlineStart: `${offset * 100}%`,
              inlineSize: span === 0 ? "2px" : `${span * 100}%`,
            }}
          />
        ) : null}
      </div>
      <div data-slot="workflow-lane-caption">
        {Number.isFinite(Date.parse(step.startedAt)) && (
          <time dateTime={step.startedAt}>
            {new Date(step.startedAt).toLocaleTimeString(locale)}
          </time>
        )}
        {seconds !== null ? (
          <span>
            <T>
              <Var>{seconds.toLocaleString(locale, { maximumFractionDigits: 1 })}</Var> s
            </T>
          </span>
        ) : open ? (
          <span>
            <T>In progress</T>
          </span>
        ) : null}
      </div>
      {step.detail !== null && step.kind !== "sleep" && (
        <p className="whitespace-pre-wrap wrap-anywhere">{step.detail}</p>
      )}
      {step.detail !== null &&
        step.kind === "sleep" &&
        lane.open &&
        Number.isFinite(Date.parse(step.detail)) && (
          <p data-slot="workflow-lane-attempts">
            <T>
              Scheduled resume <Var>{new Date(step.detail).toLocaleTimeString(locale)}</Var>
            </T>
          </p>
        )}
      {(step.result !== null || step.said !== null) && (
        <details data-slot="workflow-lane-result">
          <summary>
            <T>Result</T>
          </summary>
          {step.result !== null && <ResultValue value={step.result} />}
          {step.said !== null && <p className="whitespace-pre-wrap wrap-anywhere">{step.said}</p>}
        </details>
      )}
    </li>
  );
}

function WorkflowRunLanes({
  run,
  steps,
  locale,
}: {
  readonly run: WorkflowRun;
  readonly steps: readonly WorkflowStep[];
  readonly locale: string;
}) {
  const lanes = recordedWorkflowLanes(run, steps);
  return (
    <section data-slot="workflow-lanes">
      <header>
        <h3>
          <T>Steps</T>
        </h3>
        <span>
          <T>Recorded timeline</T>
        </span>
      </header>
      {lanes.rows.length === 0 ? (
        <p>
          <T>No steps recorded.</T>
        </p>
      ) : (
        <>
          <div data-slot="workflow-lane-axis">
            {lanes.startMs !== null && (
              <time>{new Date(lanes.startMs).toLocaleTimeString(locale)}</time>
            )}
            {lanes.observedMs !== null && (
              <time>{new Date(lanes.observedMs).toLocaleTimeString(locale)}</time>
            )}
          </div>
          <ul>
            {lanes.rows.map((lane) => (
              <WorkflowStepDetails key={lane.step.name} lane={lane} locale={locale} />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function WorkflowQuestionCard({
  question,
  disabled,
  onAnswer,
}: {
  readonly question: WorkflowQuestion;
  readonly disabled: boolean;
  readonly onAnswer: (choice: string, reason: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const [submitted, setSubmitted] = useState(false);
  const [reason, setReason] = useState("");
  const prompt = readWorkflowQuestion(question);
  return (
    <section data-slot="secondary-resource-card">
      <h3 className="font-medium">{prompt.title}</h3>
      {prompt.body && <p className="whitespace-pre-wrap wrap-anywhere">{prompt.body}</p>}
      <Input
        value={reason}
        onChange={(event) => setReason(event.currentTarget.value)}
        aria-label={gt("Reason")}
        placeholder={gt("Reason (optional)")}
      />
      <div className="flex flex-wrap gap-2">
        {prompt.choices.length === 0 && (
          <p>
            <T>No answer choices are available.</T>
          </p>
        )}
        {[...new Set(prompt.choices)].map((choice, index) => (
          <Button
            key={choice}
            size="compact"
            variant={index === 0 ? "default" : "ghost-muted"}
            disabled={disabled || submitted}
            onClick={async () => {
              if (await onAnswer(choice, reason.trim())) setSubmitted(true);
            }}
          >
            {choice}
          </Button>
        ))}
      </div>
      {submitted && (
        <p role="status">
          <T>Waiting for the workflow to update…</T>
        </p>
      )}
    </section>
  );
}

export function WorkflowRunDetail({
  environmentId,
  runId,
  questions,
  connected,
}: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly questions: ReadonlyArray<WorkflowQuestion>;
  readonly connected: boolean;
}) {
  const resolve = useMessages();
  const locale = useLocale();
  const target = { environmentId, input: { runId } };
  const detail = useEnvironmentQuery(serverEnvironment.workflowRun(target), resolve);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const resume = useAtomCommand(serverEnvironment.resumeWorkflowRun, { reportFailure: false });
  const cancel = useAtomCommand(serverEnvironment.cancelWorkflowRun, { reportFailure: false });
  const answer = useAtomCommand(serverEnvironment.answerWorkflowQuestion, { reportFailure: false });
  const mutation = useWorkbenchMutation(detail.refresh);

  if (!detail.isSuccess || detail.data === null) {
    return <WorkbenchQueryFeedback query={detail} />;
  }

  const { run, steps } = detail.data;
  const disabled = !connected || !canOperate || detail.isPending || mutation.pending;
  const cards = new Map(
    questions.map(
      (question) =>
        [
          question.name,
          <WorkflowQuestionCard
            key={JSON.stringify([question.name, question.askedAt])}
            question={question}
            disabled={disabled}
            onAnswer={(choice, reason) =>
              mutation.run(() =>
                answer({
                  environmentId,
                  input: {
                    runId,
                    name: question.name,
                    choice,
                    ...(reason.length > 0 ? { reason } : {}),
                  },
                }),
              )
            }
          />,
        ] as const,
    ),
  );
  return (
    <section className="space-y-3 pt-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-semibold wrap-anywhere">{workflowDisplayTitle(run)}</h2>
        <WorkflowRunStatusBadge status={run.status} />
      </div>
      <details className="text-xs wrap-anywhere text-(color:--ex-text-muted)">
        <summary className="cursor-pointer tabular-nums">
          <T>Run details</T> ·{" "}
          <time dateTime={run.startedAt}>{new Date(run.startedAt).toLocaleString(locale)}</time>
          {run.endedAt && (
            <>
              {" "}
              → <time dateTime={run.endedAt}>{new Date(run.endedAt).toLocaleString(locale)}</time>
            </>
          )}
        </summary>
        <T>
          <Var>{run.workflow}</Var> · Version <Var>{run.version}</Var> · Run <Var>{run.runId}</Var>
        </T>
      </details>
      {run.retired && (
        <p>
          <T>This workflow version is no longer registered.</T>
        </p>
      )}
      <WorkflowRunLanes run={run} steps={steps} locale={locale} />
      {detail.data.plan && (
        <details data-slot="workflow-run-plan">
          <summary>
            <T>Workflow canvas</T>
          </summary>
          <WorkflowGraph
            nodes={detail.data.plan.nodes}
            steps={steps}
            payload={detail.data.planInput}
          />
        </details>
      )}
      {run.detail !== null && <p className="whitespace-pre-wrap wrap-anywhere">{run.detail}</p>}
      {run.resumesAt !== null && (
        <p>
          <T>
            Scheduled resume <Var>{new Date(run.resumesAt).toLocaleString(locale)}</Var>
          </T>
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {run.status === "paused" && !run.retired && run.endedAt === null && (
          <Button
            size="compact"
            disabled={disabled}
            onClick={() => void mutation.run(() => resume(target))}
          >
            <T>Resume run</T>
          </Button>
        )}
        {run.endedAt === null && (
          <WorkflowConfirmation
            label={<T>Cancel run</T>}
            description={
              <T>
                Cancel run <Var>{run.runId}</Var>?
              </T>
            }
            destructive
            disabled={disabled}
            onConfirm={() => void mutation.run(() => cancel(target))}
          />
        )}
      </div>
      {mutation.error && <p role="alert">{mutation.error}</p>}
      {mutation.pending && (
        <p role="status">
          <T>Waiting for the server…</T>
        </p>
      )}
      {[...cards.values()]}
      {run.result !== null && (
        <section data-slot="secondary-resource-card">
          <h3 className="font-medium">
            <T>Result</T>
          </h3>
          <ResultValue value={run.result} />
        </section>
      )}
    </section>
  );
}

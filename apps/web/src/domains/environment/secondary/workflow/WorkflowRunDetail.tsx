import { WorkflowGraph } from "./WorkflowGraph";
import { workflowDisplayTitle, workflowDurationLabel } from "./workflowLanes";
import { WorkflowModelSummary, type WorkflowModelsByStep } from "./WorkflowModelMarks";
import { WorkflowRunTimeline } from "./WorkflowRunTimeline";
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
import { useState, type ReactNode } from "react";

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

function WorkflowRunSummary({
  run,
  steps,
  models,
  unknown,
  controls,
  actions,
}: {
  readonly run: WorkflowRun;
  readonly steps: readonly WorkflowStep[];
  readonly models: WorkflowModelsByStep;
  readonly unknown: boolean;
  readonly controls: ReactNode;
  readonly actions: ReactNode;
}) {
  const gt = useGT(),
    locale = useLocale();
  const start = new Date(run.startedAt);
  const elapsed = Date.parse(run.endedAt ?? run.updatedAt) - start.getTime();
  const completed = steps.filter((step) => step.status === "completed").length;
  return (
    <header data-slot="workflow-run-summary">
      <div data-slot="workflow-run-primary">
        <div data-slot="workflow-run-title">
          <h2>{workflowDisplayTitle(run)}</h2>
          <WorkflowRunStatusBadge status={run.status} />
        </div>
        <div data-slot="workflow-run-actions">
          {controls}
          {actions}
        </div>
      </div>
      <div data-slot="workflow-run-meta">
        <time dateTime={run.startedAt}>
          {gt("Started {time}", {
            time: start.toLocaleString(locale, {
              month: "short",
              day: "numeric",
              hour: "numeric",
              minute: "2-digit",
            }),
          })}
        </time>
        {run.endedAt && Number.isFinite(elapsed) && elapsed >= 0 && (
          <span>{gt("Took {duration}", { duration: workflowDurationLabel(elapsed, locale) })}</span>
        )}
        {steps.length > 0 && (
          <span>{gt("{completed} of {total} steps done", { completed, total: steps.length })}</span>
        )}
        <WorkflowModelSummary models={models} unknown={unknown} />
        <details data-slot="workflow-run-technical">
          <summary>
            <T>Run details</T>
          </summary>
          <div>
            <time dateTime={run.startedAt}>{start.toLocaleString(locale)}</time>
            {run.endedAt && (
              <span>
                {" "}
                → <time dateTime={run.endedAt}>{new Date(run.endedAt).toLocaleString(locale)}</time>
              </span>
            )}
            <p>
              <T>
                <Var>{run.workflow}</Var> · Version <Var>{run.version}</Var> · Run{" "}
                <Var>{run.runId}</Var>
              </T>
            </p>
          </div>
        </details>
      </div>
    </header>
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
  const [view, setView] = useState<"timeline" | "canvas">("timeline");
  const [selected, setSelected] = useState("");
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
  const models = new Map(
    steps.flatMap((step) =>
      step.kind === "agent" && step.modelEvidence ? [[step.name, step.modelEvidence] as const] : [],
    ),
  );
  const unknownModels = steps.filter((step) => step.kind === "agent" && !step.modelEvidence).length;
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
      <WorkflowRunSummary
        run={run}
        steps={steps}
        models={models}
        unknown={unknownModels > 0}
        controls={
          detail.data.plan && (
            <div data-slot="workflow-view-switch">
              <button
                type="button"
                aria-pressed={view === "timeline"}
                onClick={() => setView("timeline")}
              >
                <T>Timeline</T>
              </button>
              <button
                type="button"
                aria-pressed={view === "canvas"}
                onClick={() => setView("canvas")}
              >
                <T>Flowchart</T>
              </button>
            </div>
          )
        }
        actions={
          <>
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
          </>
        }
      />
      {run.retired && (
        <p>
          <T>This workflow version is no longer registered.</T>
        </p>
      )}
      {run.detail !== null &&
        (run.status === "paused" ||
          run.status === "stopped" ||
          (run.status === "waiting" && questions.length > 0)) && (
          <p className="whitespace-pre-wrap wrap-anywhere">{run.detail}</p>
        )}
      {run.resumesAt !== null && (
        <p className="text-(color:--ex-text-muted)">
          <T>
            Scheduled resume <Var>{new Date(run.resumesAt).toLocaleString(locale)}</Var>
          </T>
        </p>
      )}
      {mutation.error && <p role="alert">{mutation.error}</p>}
      {mutation.pending && (
        <p role="status">
          <T>Waiting for the server…</T>
        </p>
      )}
      {[...cards.values()]}
      {view === "canvas" && detail.data.plan ? (
        <WorkflowGraph
          nodes={detail.data.plan.nodes}
          steps={steps}
          payload={detail.data.planInput}
          selected={selected}
          models={models}
          onInspect={setSelected}
        />
      ) : (
        <WorkflowRunTimeline
          observedAt={detail.data.observedAt}
          environmentId={environmentId}
          refresh={detail.refresh}
          key={run.runId}
          run={run}
          steps={steps}
          nodes={detail.data.plan?.nodes}
          connected={connected}
          models={models}
          selected={selected}
          onSelect={setSelected}
        />
      )}
      {view === "canvas" && run.result !== null && (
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

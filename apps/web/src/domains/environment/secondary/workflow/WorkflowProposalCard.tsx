import { selectBotById } from "@exodus/client-runtime/bot";
import { AuthOrchestrationOperateScope, AuthTerminalOperateScope } from "@exodus/contracts/access";
import type { AutomationDraftDetails } from "@exodus/contracts/automation";
import type { ScheduledTaskTimeSchedule } from "@exodus/contracts/observation";
import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { WorkflowPlan, WorkflowPlanProposalRef } from "@exodus/contracts/workflow";
import { T, Var, useGT, useMessages, useLocale } from "gt-react";
import { useState, useId, type ReactNode } from "react";

import { useEnvironmentScope } from "~/environments/access";
import { useEnvironment } from "~/environments/environments";
import { useExodusDomainProjection } from "~/environments/exodus";
import { useProjects } from "~/environments/entities";
import { serverEnvironment } from "~/environments/server";
import { useAtomCommand } from "~/rpc/atomHooks";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import { ProviderMark, resolveProviderMarkId } from "~/ui/brand/ProviderMark";
import { formatBytes } from "~/ui/formatBytes";
import { Button } from "~/ui/primitives/button";
import { FlowArrow, Clock, CaretDown } from "~/ui/icons";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { useWorkbenchMutation, WorkbenchQueryFeedback } from "../WorkbenchControls";
import { WorkflowGraph } from "./WorkflowGraph";
import "./workflow-proposal.css";

type RequestProps = {
  readonly environmentId: EnvironmentId;
  readonly proposal: WorkflowPlanProposalRef;
};

function ProposalShell({
  title,
  automation,
  settled = false,
  children,
}: {
  title: ReactNode;
  automation?: boolean;
  settled?: boolean;
  children?: ReactNode;
}) {
  const Icon = automation ? Clock : FlowArrow;
  return (
    <section data-slot="workflow-proposal-card" data-settled={settled || undefined}>
      {!settled && (
        <header>
          <Icon size={18} aria-hidden />
          <strong>{title}</strong>
        </header>
      )}
      {children}
    </section>
  );
}

/** Only a verified final receipt collapses the review. Acceptance or an
 * unfinished registration must keep the user's next action visible. */
function ProposalReceipt({
  settled,
  automation,
  title,
  status,
  children,
}: {
  readonly settled: boolean;
  readonly automation?: boolean;
  readonly title: ReactNode;
  readonly status: ReactNode;
  readonly children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const Icon = automation ? Clock : FlowArrow;
  return (
    <>
      {settled && (
        <button
          type="button"
          data-slot="workflow-proposal-receipt"
          aria-expanded={expanded}
          aria-controls={detailsId}
          onClick={() => setExpanded(!expanded)}
        >
          <Icon size={16} aria-hidden />
          <strong>{title}</strong>
          <span role="status">{status}</span>
          <CaretDown size={15} aria-hidden />
        </button>
      )}
      <RevealDisclosure open={!settled || expanded} id={detailsId}>
        <div data-slot="workflow-proposal-review-body">{children}</div>
      </RevealDisclosure>
    </>
  );
}

function ResponsibleBot({ environmentId, botId }: { environmentId: EnvironmentId; botId: BotId }) {
  const state = useExodusDomainProjection(environmentId, ["bots"]).state;
  return <span>{selectBotById(state, botId)?.name ?? botId}</span>;
}

function PlanPreview({
  plan,
  environmentId,
}: {
  plan: WorkflowPlan;
  environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const worker = plan.nodes.some((node) => node.kind === "worker");
  const project = useProjects().find(
    (item) =>
      item.environmentId === environmentId && item.id === plan.projectId && item.isScratch !== true,
  );
  return (
    <div data-slot="workflow-proposal-preview">
      <div data-slot="workflow-proposal-name">
        <strong>{plan.name}</strong>
        <span>v{plan.version}</span>
      </div>
      {worker && plan.botId && (
        <p>
          <T>Responsible Bot</T> ·{" "}
          <ResponsibleBot environmentId={environmentId} botId={plan.botId} />
        </p>
      )}
      {worker && (
        <p>
          <T>Project scope</T> · {project?.title ?? plan.projectId ?? gt("Personal workspace")}
        </p>
      )}
      {worker && (
        <div data-slot="workflow-proposal-worker-models">
          {plan.nodes
            .filter((node) => node.kind === "worker")
            .map((node) => (
              <span key={node.id} data-slot="workflow-proposal-model">
                <strong>{node.id}</strong>
                {node.modelSelection && (
                  <ProviderMark
                    id={resolveProviderMarkId(node.modelSelection.model, "custom")}
                    size={14}
                    variant="model"
                  />
                )}
                {node.modelSelection?.model ?? gt("Bot default model")}
              </span>
            ))}
        </div>
      )}
      <WorkflowGraph nodes={plan.nodes} />
      <details>
        <summary>
          <T>Review step instructions</T>
        </summary>
        <ol data-slot="workflow-proposal-steps">
          {plan.nodes.map((node) => (
            <li key={node.id}>
              <strong>
                {node.id} <small>· {node.kind}</small>
              </strong>
              {node.parameter && <p>{node.parameter}</p>}
              {node.kind === "worker" && (
                <span data-slot="workflow-proposal-model">
                  {node.modelSelection && (
                    <ProviderMark
                      id={resolveProviderMarkId(node.modelSelection.model, "custom")}
                      size={14}
                      variant="model"
                    />
                  )}
                  {node.modelSelection?.model ?? gt("Bot default model")}
                  {node.modelSelection?.effort && <> · {node.modelSelection.effort}</>}
                </span>
              )}
            </li>
          ))}
        </ol>
      </details>
    </div>
  );
}

function ProposalActions({
  confirm,
  reject,
  pending,
  disabled,
  confirmDisabled,
  error,
  label,
}: {
  confirm: () => void;
  reject?: () => void;
  pending: boolean;
  disabled: boolean;
  confirmDisabled?: boolean;
  error: string | null;
  label: ReactNode;
}) {
  return (
    <>
      {error && <p role="alert">{error}</p>}
      <footer data-slot="workflow-proposal-actions">
        {reject && (
          <Button
            variant="ghost-muted"
            size="compact"
            disabled={pending || disabled}
            onClick={reject}
          >
            <T>Reject</T>
          </Button>
        )}
        <Button size="compact" disabled={pending || disabled || confirmDisabled} onClick={confirm}>
          {pending ? <T>Working…</T> : label}
        </Button>
      </footer>
    </>
  );
}

function WorkflowPlanCard({ environmentId, proposal }: RequestProps) {
  const resolve = useMessages();
  const target = { environmentId, input: proposal };
  const query = useEnvironmentQuery(serverEnvironment.workflowPlanProposal(target), resolve);
  const confirm = useAtomCommand(serverEnvironment.confirmWorkflowPlan, { reportFailure: false });
  const reject = useAtomCommand(serverEnvironment.rejectWorkflowPlan, { reportFailure: false });
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const terminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const mutation = useWorkbenchMutation(query.refresh);
  const review = query.isSuccess ? query.data : null;
  return (
    <ProposalShell
      title={<T>Workflow proposal</T>}
      settled={!!review && (review.decision === "rejected" || review.registered)}
    >
      {review ? (
        <ProposalReceipt
          settled={review.decision === "rejected" || review.registered}
          title={review.plan.name}
          status={review.decision === "rejected" ? <T>Rejected</T> : <T>Workflow created</T>}
        >
          <PlanPreview plan={review.plan} environmentId={environmentId} />
          {review.base && (
            <p>
              <T>Previous version</T> · v{review.base.version}
            </p>
          )}
          {!review.registered && review.decision !== "rejected" && (
            <>
              <p>
                {review.decision === "approved" ? (
                  <T>Approved, but registration is unfinished. Retry this exact proposal.</T>
                ) : (
                  <T>Confirm to register this workflow. It will not run yet.</T>
                )}
              </p>
              <ProposalActions
                confirm={() => void mutation.run(() => confirm(target))}
                {...(review.decision === "pending"
                  ? { reject: () => void mutation.run(() => reject(target)) }
                  : {})}
                pending={mutation.pending || query.isPending}
                disabled={!operate || !terminal}
                label={
                  review.decision === "pending" ? <T>Create workflow</T> : <T>Retry registration</T>
                }
                error={mutation.error}
              />
            </>
          )}
        </ProposalReceipt>
      ) : (
        <WorkbenchQueryFeedback query={query} />
      )}
    </ProposalShell>
  );
}

type Schedule = ScheduledTaskTimeSchedule;
function ScheduleLabel({ schedule }: { schedule: Schedule }) {
  const locale = useLocale();
  if (schedule.type === "once")
    return (
      <time dateTime={schedule.runAt}>
        {new Date(schedule.runAt).toLocaleString(locale)} · {schedule.runAt}
      </time>
    );
  if (schedule.type === "interval")
    return (
      <T>
        Every <Var>{schedule.everyMs / 60000}</Var> minutes
      </T>
    );
  const days = schedule.weekdays;
  if (!days?.length || days.length === 7)
    return (
      <T>
        Daily <Var>{schedule.timeOfDay}</Var>
      </T>
    );
  const formatter = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" });
  const weekdays = days
    .map((day) => formatter.format(new Date(Date.UTC(2024, 0, 7 + day))))
    .join(" · ");
  return (
    <span>
      {weekdays} · {schedule.timeOfDay}
    </span>
  );
}

function AutomationReview({
  environmentId,
  review,
}: {
  environmentId: EnvironmentId;
  review: Extract<AutomationDraftDetails, { draft: unknown }>;
}) {
  const { draft } = review;
  const project = useProjects().find(
    (item) =>
      item.environmentId === environmentId &&
      item.id === review.projectId &&
      item.isScratch !== true,
  );
  const schedule =
    draft.trigger.kind === "schedule" ? draft.trigger.schedule : review.source?.schedule;
  const plan = useEnvironmentQuery(
    draft.execution.kind === "workflow"
      ? serverEnvironment.workflowPlanProposal({
          environmentId,
          input: draft.execution.proposal,
        })
      : null,
    useMessages(),
  );
  return (
    <div data-slot="workflow-proposal-preview">
      <strong>{draft.title}</strong>
      <dl data-slot="workflow-proposal-facts">
        <dt>
          <T>Trigger</T>
        </dt>
        <dd>
          {schedule && <ScheduleLabel schedule={schedule} />}
          {review.source && (
            <span>
              {review.source.targetLabel} · {review.source.sourceKind}
            </span>
          )}
        </dd>
        <dt>
          <T>Responsible Bot</T>
        </dt>
        <dd>
          <ResponsibleBot environmentId={environmentId} botId={review.botId} />
        </dd>
        <dt>
          <T>Maximum runs per hour</T>
        </dt>
        <dd>{review.maxRunsPerHour}</dd>
        <dt>
          <T>Project</T>
        </dt>
        <dd>{project?.title ?? review.projectId ?? <T>Personal workspace</T>}</dd>
        <dt>
          <T>Allowed tools</T>
        </dt>
        <dd>{review.toolIds.length ? review.toolIds.join(", ") : <T>None</T>}</dd>
      </dl>
      {draft.execution.readProjectFiles && (
        <p>
          <T>Requests read access to project files.</T>
        </p>
      )}
      {schedule?.type === "fixed_time" && (
        <p>
          <T>Uses the host's local time.</T>
        </p>
      )}
      {draft.execution.kind === "bot_worker" ? (
        <p data-slot="workflow-proposal-prompt">{draft.execution.prompt}</p>
      ) : (
        <>
          {plan.isSuccess && plan.data ? (
            <PlanPreview plan={plan.data.plan} environmentId={environmentId} />
          ) : (
            <WorkbenchQueryFeedback query={plan} />
          )}
          {draft.execution.input && (
            <details>
              <summary>
                <T>Workflow input</T>
              </summary>
              <pre>{JSON.stringify(draft.execution.input, null, 2)}</pre>
            </details>
          )}
        </>
      )}
    </div>
  );
}

function AutomationEditReview({
  environmentId,
  review,
}: {
  environmentId: EnvironmentId;
  review: Extract<AutomationDraftDetails, { edit: unknown }>;
}) {
  const { before, after } = review.edit;
  const changes = [
    { id: "title", label: <T>Title</T>, before: before.title, after: after.title },
    { id: "prompt", label: <T>Worker instructions</T>, before: before.prompt, after: after.prompt },
    {
      id: "limit",
      label: <T>Maximum runs per hour</T>,
      before: before.maxRunsPerHour,
      after: after.maxRunsPerHour,
    },
  ].filter((change) => change.before !== change.after);
  return (
    <div data-slot="workflow-proposal-preview">
      <div data-slot="workflow-proposal-name">
        <strong>{before.title}</strong>
        <span>{before.status === "paused" ? <T>Paused</T> : <T>Active</T>}</span>
      </div>
      <div data-slot="automation-edit-changes">
        {changes.map((change) => (
          <section key={change.id}>
            <h4>{change.label}</h4>
            <div data-slot="automation-edit-comparison">
              <div>
                <span>
                  <T>Before</T>
                </span>
                <p>{change.before}</p>
              </div>
              <div>
                <span>
                  <T>After</T>
                </span>
                <p>{change.after}</p>
              </div>
            </div>
          </section>
        ))}
      </div>
      <dl data-slot="workflow-proposal-facts">
        <dt>
          <T>Trigger</T>
        </dt>
        <dd>
          {review.source?.schedule && <ScheduleLabel schedule={review.source.schedule} />}
          {review.source && !review.source.schedule && (
            <span>
              {review.source.targetLabel} · {review.source.sourceKind}
            </span>
          )}
        </dd>
        <dt>
          <T>Responsible Bot</T>
        </dt>
        <dd>
          <ResponsibleBot environmentId={environmentId} botId={review.botId} />
        </dd>
        {before.workflowName && (
          <>
            <dt>
              <T>Workflow</T>
            </dt>
            <dd>
              {before.workflowName} · v{before.workflowVersion}
            </dd>
          </>
        )}
      </dl>
      <p>
        <T>The trigger, workflow version, status and existing permissions will stay unchanged.</T>
      </p>
    </div>
  );
}

function memoryThreshold(bytes: number) {
  const formatted = formatBytes(bytes);
  const [amount, unit] = formatted.split(" ");
  const units = ["B", "KB", "MB", "GB", "TB"];
  return Number(amount) * 1024 ** units.indexOf(unit ?? "") === bytes
    ? formatted
    : `${formatted} (${bytes} B)`;
}

function ObservationReview({
  review,
}: {
  review: Extract<AutomationDraftDetails, { observe: unknown }>;
}) {
  const { title, source } = review.observe;
  const condition = source.kind === "host_perception" ? source.condition : null;
  return (
    <div data-slot="workflow-proposal-preview">
      <strong>{title}</strong>
      <dl data-slot="workflow-proposal-facts">
        <dt>
          <T>Monitor</T>
        </dt>
        <dd>
          {source.kind === "schedule" ? (
            <T>Time schedule</T>
          ) : condition === "notices" ? (
            <T>Local device notices</T>
          ) : (
            <T>Available device memory</T>
          )}
        </dd>
        {source.kind === "schedule" && (
          <>
            <dt>
              <T>Schedule</T>
            </dt>
            <dd>
              <ScheduleLabel schedule={source.schedule} />
            </dd>
          </>
        )}
        {condition && condition !== "notices" && (
          <>
            <dt>
              <T>Notify below</T>
            </dt>
            <dd>
              <T>
                <Var>{memoryThreshold(condition.belowBytes)}</Var> for{" "}
                <Var>{condition.belowSeconds}</Var> seconds
              </T>
            </dd>
            <dt>
              <T>Recovery threshold</T>
            </dt>
            <dd>
              <T>
                <Var>{memoryThreshold(condition.recoverBytes)}</Var> for{" "}
                <Var>{condition.recoverSeconds}</Var> seconds
              </T>
            </dd>
          </>
        )}
        <dt>
          <T>Visibility</T>
        </dt>
        <dd>
          <T>Personal · only you</T>
        </dd>
      </dl>
      {source.kind === "schedule" && source.schedule.type === "fixed_time" && (
        <p>
          <T>Uses the host's local time.</T>
        </p>
      )}
      <p data-slot="workflow-proposal-prompt">
        <T>
          This only creates a personal monitor. It does not start automatic work or grant the Bot
          access to your observations.
        </T>
      </p>
    </div>
  );
}

function AutomationDraftCard({ environmentId, proposal }: RequestProps) {
  const resolve = useMessages();
  const target = { environmentId, input: proposal };
  const query = useEnvironmentQuery(serverEnvironment.automationDraft(target), resolve);
  const confirm = useAtomCommand(serverEnvironment.confirmAutomationDraft, {
    reportFailure: false,
  });
  const reject = useAtomCommand(serverEnvironment.rejectAutomationDraft, { reportFailure: false });
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const terminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const mutation = useWorkbenchMutation(query.refresh);
  const review = query.isSuccess ? query.data : null;
  const plan = useEnvironmentQuery(
    review && "draft" in review && review.draft.execution.kind === "workflow"
      ? serverEnvironment.workflowPlanProposal({
          environmentId,
          input: review.draft.execution.proposal,
        })
      : null,
    resolve,
  );
  const statuses = {
    active: <T>Active</T>,
    paused: <T>Paused</T>,
    awaiting_approval: <T>Awaiting approval</T>,
    revoked: <T>Revoked</T>,
    unbound: <T>Unbound</T>,
  };
  const settled =
    review?.decision?.status === "rejected" ||
    review?.decision?.status === "active" ||
    review?.decision?.status === "subscribed";
  const observationStatuses = {
    active: <T>Monitoring saved</T>,
    paused: <T>Paused</T>,
    revoked: <T>Revoked</T>,
    deleted: <T>Deleted</T>,
  };
  return (
    <ProposalShell
      title={
        review && "observe" in review ? (
          <T>Observation proposal</T>
        ) : review && "edit" in review ? (
          <T>Automation update proposal</T>
        ) : (
          <T>Automation proposal</T>
        )
      }
      automation
      settled={settled}
    >
      {review ? (
        <ProposalReceipt
          automation
          settled={settled}
          title={
            "observe" in review
              ? review.observe.title
              : "edit" in review
                ? review.decision?.status === "active"
                  ? review.edit.after.title
                  : review.edit.before.title
                : review.draft.title
          }
          status={
            review.decision?.status === "rejected" ? (
              <T>Rejected</T>
            ) : "observe" in review ? (
              review.subscriptionStatus ? (
                observationStatuses[review.subscriptionStatus]
              ) : (
                <T>Current status unavailable</T>
              )
            ) : review.ruleStatus ? (
              statuses[review.ruleStatus]
            ) : (
              <T>Current status unavailable</T>
            )
          }
        >
          {"observe" in review ? (
            <ObservationReview review={review} />
          ) : "edit" in review ? (
            <AutomationEditReview environmentId={environmentId} review={review} />
          ) : (
            <AutomationReview environmentId={environmentId} review={review} />
          )}
          {!settled && (
            <>
              <p>
                {"observe" in review ? (
                  <T>Confirm to save this monitor with the exact conditions above.</T>
                ) : "edit" in review ? (
                  <T>
                    Confirm to apply only the changes shown above. Until then the current automation
                    remains unchanged.
                  </T>
                ) : (
                  <T>Confirm to activate these exact trigger and execution permissions.</T>
                )}
              </p>
              <ProposalActions
                confirm={() => void mutation.run(() => confirm(target))}
                reject={() => void mutation.run(() => reject(target))}
                pending={mutation.pending || query.isPending}
                disabled={!operate}
                confirmDisabled={
                  "draft" in review &&
                  review.draft.execution.kind === "workflow" &&
                  (!terminal || !plan.isSuccess || plan.data?.decision === "rejected")
                }
                label={
                  "observe" in review ? (
                    <T>Start monitoring</T>
                  ) : "edit" in review ? (
                    <T>Apply changes</T>
                  ) : (
                    <T>Activate automation</T>
                  )
                }
                error={mutation.error}
              />
            </>
          )}
        </ProposalReceipt>
      ) : (
        <WorkbenchQueryFeedback query={query} />
      )}
    </ProposalShell>
  );
}

/** Markers are untrusted display hints. All review and decisions go through the
 * authenticated Host's proposal receipt, not the embedded rich view state. */
export function WorkflowProposalCard({
  environmentId,
  kind,
  proposal,
}: RequestProps & { kind: "workflow" | "automation" }) {
  const connected = useEnvironment(environmentId)?.connection.phase === "connected";
  if (!connected) return <ProposalShell title={<T>Proposal unavailable while disconnected.</T>} />;
  const props = { environmentId, proposal };
  return kind === "workflow" ? <WorkflowPlanCard {...props} /> : <AutomationDraftCard {...props} />;
}

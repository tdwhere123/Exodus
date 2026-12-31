import { selectBotById } from "@exodus/client-runtime/bot";
import { AuthOrchestrationOperateScope, AuthTerminalOperateScope } from "@exodus/contracts/access";
import type { AutomationDraftDetails } from "@exodus/contracts/automation";
import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { WorkflowPlan, WorkflowPlanProposalRef } from "@exodus/contracts/workflow";
import { T, Var, useGT, useMessages, useLocale } from "gt-react";
import type { ReactNode } from "react";

import { useEnvironmentScope } from "~/environments/access";
import { useEnvironment } from "~/environments/environments";
import { useExodusDomainProjection } from "~/environments/exodus";
import { serverEnvironment } from "~/environments/server";
import { useAtomCommand } from "~/rpc/atomHooks";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import { ProviderMark, resolveProviderMarkId } from "~/ui/brand/ProviderMark";
import { Button } from "~/ui/primitives/button";
import { FlowArrow, Clock } from "~/ui/icons";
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
  children,
}: {
  title: ReactNode;
  automation?: boolean;
  children?: ReactNode;
}) {
  const Icon = automation ? Clock : FlowArrow;
  return (
    <section data-slot="workflow-proposal-card">
      <header>
        <Icon size={18} aria-hidden />
        <strong>{title}</strong>
      </header>
      {children}
    </section>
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
    <ProposalShell title={<T>Workflow proposal</T>}>
      {review ? (
        <>
          <PlanPreview plan={review.plan} environmentId={environmentId} />
          {review.base && (
            <p>
              <T>Previous version</T> · v{review.base.version}
            </p>
          )}
          {review.decision === "rejected" ? (
            <p role="status">
              <T>Rejected</T>
            </p>
          ) : review.registered ? (
            <p role="status">
              <T>Workflow created</T>
            </p>
          ) : (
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
        </>
      ) : (
        <WorkbenchQueryFeedback query={query} />
      )}
    </ProposalShell>
  );
}

type Schedule = NonNullable<NonNullable<AutomationDraftDetails["source"]>["schedule"]>;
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
  review: AutomationDraftDetails;
}) {
  const { draft } = review;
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
        <dd>{review.projectId ?? <T>None</T>}</dd>
        <dt>
          <T>Allowed tools</T>
        </dt>
        <dd>{review.toolIds.length ? review.toolIds.join(", ") : <T>None</T>}</dd>
      </dl>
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
    review?.draft.execution.kind === "workflow"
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
  return (
    <ProposalShell title={<T>Automation proposal</T>} automation>
      {review ? (
        <>
          <AutomationReview environmentId={environmentId} review={review} />
          {review.decision?.status === "rejected" ? (
            <p role="status">
              <T>Rejected</T>
            </p>
          ) : review.decision?.status === "active" ? (
            <p role="status">
              {review.ruleStatus ? statuses[review.ruleStatus] : <T>Current status unavailable</T>}
            </p>
          ) : (
            <>
              <p>
                <T>Confirm to activate these exact trigger and execution permissions.</T>
              </p>
              <ProposalActions
                confirm={() => void mutation.run(() => confirm(target))}
                reject={() => void mutation.run(() => reject(target))}
                pending={mutation.pending || query.isPending}
                disabled={!operate}
                confirmDisabled={
                  review.draft.execution.kind === "workflow" &&
                  (!terminal || !plan.isSuccess || plan.data?.decision === "rejected")
                }
                label={<T>Activate automation</T>}
                error={mutation.error}
              />
            </>
          )}
        </>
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

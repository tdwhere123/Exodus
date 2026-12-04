import { groupWorkflowRuns, defaultWorkflowRunId } from "@exodus/client-runtime/workflow";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import { WORKFLOW_WORKBENCH_RUN_ID, type ViewProps } from "~/space/viewRegistry";
import { useEnvironment, usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { FlowArrow } from "~/ui/icons";
import { SegmentedControl } from "~/ui/navigation/SegmentedControl";
import { Button } from "~/ui/primitives/button";
import { WorkbenchQueryFeedback } from "./WorkbenchControls";
import { WorkflowDefinitions } from "./workflow/WorkflowDefinitions";
import { WorkflowRunDetail, WorkflowRunStatusBadge } from "./workflow/WorkflowRunDetail";
import "./secondary-views.css";

type WorkbenchTab = "runs" | "definitions";

export default function WorkflowResourceView({ resource, visible }: ViewProps<"workflow">) {
  const environmentId = usePrimaryEnvironmentId();
  const gt = useGT();
  const title =
    resource.runId === WORKFLOW_WORKBENCH_RUN_ID
      ? gt("Workflows")
      : (resource.workflow ?? resource.runId);

  return (
    <section
      data-slot="secondary-resource-view"
      data-resource-kind="workflow"
      data-visible={visible ? "true" : "false"}
      aria-label={title}
    >
      <header data-slot="secondary-resource-header">
        <div data-slot="secondary-resource-heading">
          <FlowArrow size={15} aria-hidden="true" />
          <span data-slot="secondary-resource-title">{title}</span>
        </div>
      </header>
      {visible &&
        (environmentId === null ? (
          <div data-slot="secondary-resource-body">
            <p role="status">
              <T>Connect to an environment to view workflows.</T>
            </p>
          </div>
        ) : (
          <WorkflowWorkbench
            key={JSON.stringify([environmentId, resource.runId])}
            environmentId={environmentId}
            initialRunId={resource.runId === WORKFLOW_WORKBENCH_RUN_ID ? null : resource.runId}
          />
        ))}
    </section>
  );
}

function WorkflowWorkbench({
  environmentId,
  initialRunId,
}: {
  readonly environmentId: EnvironmentId;
  readonly initialRunId: string | null;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [tab, setTab] = useState<WorkbenchTab>("runs");
  const [selection, setSelection] = useState(initialRunId);
  const target = { environmentId, input: {} };
  const connected = useEnvironment(environmentId)?.connection.phase === "connected";
  const live = useEnvironmentQuery(serverEnvironment.workflowsLive(target), resolve);
  const counts = useEnvironmentQuery(serverEnvironment.workflowCounts(target), resolve);
  const snapshot = live.isSuccess ? live.data : null;
  const totals = counts.isSuccess ? counts.data : null;
  const runId =
    selection ??
    (snapshot
      ? defaultWorkflowRunId(
          groupWorkflowRuns(snapshot.workflows, snapshot.runs, snapshot.questions),
        )
      : null);
  const questions = snapshot?.questions.filter((question) => question.runId === runId) ?? [];

  return (
    <div data-slot="secondary-resource-body">
      <SegmentedControl<WorkbenchTab>
        ariaLabel={gt("Workflow workbench")}
        items={[
          { id: "runs", label: <T>Runs</T> },
          { id: "definitions", label: <T>Definitions</T> },
        ]}
        value={tab}
        onValueChange={setTab}
      />
      {!connected && (
        <p role="status">
          <T>Waiting for the environment connection…</T>
        </p>
      )}
      {tab === "definitions" ? (
        <WorkflowDefinitions environmentId={environmentId} connected={connected} />
      ) : (
        <>
          {totals && (
            <p className="flex flex-wrap gap-x-4 text-sm text-(color:--ex-text-muted)">
              <span>
                <T>
                  <Var>{totals.needsYou}</Var> need attention
                </T>
              </span>
              <span>
                <T>
                  <Var>{totals.active}</Var> active
                </T>
              </span>
              <span>
                <T>
                  <Var>{totals.total}</Var> total
                </T>
              </span>
            </p>
          )}
          {!totals && <WorkbenchQueryFeedback query={counts} />}
          {!snapshot && <WorkbenchQueryFeedback query={live} />}
          {snapshot && (
            <section className="space-y-2" aria-label={gt("Recent workflow runs")}>
              {snapshot.workflows.length === 0 && (
                <p>
                  <T>No workflow definitions are registered.</T>
                </p>
              )}
              {snapshot.runs.length === 0 ? (
                <p>
                  <T>No workflow runs yet.</T>
                </p>
              ) : (
                <ul className="max-h-60 space-y-1 overflow-auto">
                  {snapshot.runs.map((run) => (
                    <li key={run.runId}>
                      <Button
                        size="compact"
                        variant={runId === run.runId ? "secondary" : "ghost-muted"}
                        aria-pressed={runId === run.runId}
                        onClick={() => setSelection(run.runId)}
                      >
                        <span>{run.title || run.workflow}</span>
                        <WorkflowRunStatusBadge status={run.status} />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
          {runId !== null && (
            <WorkflowRunDetail
              key={runId}
              environmentId={environmentId}
              runId={runId}
              questions={questions}
              connected={connected && live.isSuccess}
            />
          )}
        </>
      )}
    </div>
  );
}

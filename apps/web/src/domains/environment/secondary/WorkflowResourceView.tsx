import { groupWorkflowRuns, defaultWorkflowRunId } from "@exodus/client-runtime/workflow";
import { AuthSettingsWriteScope } from "@exodus/contracts/access";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT, useMessages } from "gt-react";
import { Activity, useState } from "react";

import { WORKFLOW_WORKBENCH_RUN_ID, type ViewProps } from "~/space/viewRegistry";
import { useEnvironment, usePrimaryEnvironmentId } from "~/environments/environments";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import { useEnvironmentScope } from "~/environments/access";
import { useAtomCommand } from "~/rpc/atomHooks";
import { serverEnvironment } from "~/environments/server";
import { FlowArrow } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { SegmentedControl } from "~/ui/navigation/SegmentedControl";
import { useWorkbenchMutation, WorkbenchQueryFeedback } from "./WorkbenchControls";
import { WorkflowConfirmation } from "./workflow/WorkflowConfirmation";
import { WorkflowDefinitions } from "./workflow/WorkflowDefinitions";
import { WorkflowRunDetail } from "./workflow/WorkflowRunDetail";
import { WorkflowRunHistory } from "./workflow/WorkflowRunHistory";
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

export function WorkflowWorkbench({
  initialWorkflowTag = null,
  showRuns,
  panel,
  environmentId,
  initialRunId,
}: {
  readonly environmentId: EnvironmentId;
  readonly initialRunId: string | null;
  readonly initialWorkflowTag?: string | null;
  readonly panel?: WorkbenchTab;
  readonly showRuns?: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [tab, setTab] = useState<WorkbenchTab>(initialRunId === null ? "definitions" : "runs");
  const [selection, setSelection] = useState(initialRunId);
  const [workflowTag, setWorkflowTag] = useState(initialWorkflowTag);
  const [search, setSearch] = useState("");
  const target = { environmentId, input: {} };
  const environment = useEnvironment(environmentId);
  const connected = environment?.connection.phase === "connected";
  const enabled = environment?.serverConfig?.settings.workflowsEnabled;
  const ready = connected && enabled === true;
  const definitions = (panel ?? tab) === "definitions";
  // Park an open draft through a reconnect without opening definitions before host approval.
  const [opened, setOpened] = useState(false);
  const mountDefinitions = definitions && enabled !== false && (ready || opened);
  if (opened !== mountDefinitions) setOpened(mountDefinitions);
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const runtimeChange = useWorkbenchMutation(() => undefined);
  const live = useEnvironmentQuery(serverEnvironment.workflowsLive(target), resolve);
  const counts = useEnvironmentQuery(serverEnvironment.workflowCounts(target), resolve);
  const snapshot = live.isSuccess ? live.data : null;
  const totals = counts.isSuccess ? counts.data : null;
  const term = search.trim().toLowerCase();
  const runs = (snapshot?.runs ?? []).filter(
    (run) =>
      (!workflowTag || `${run.workflow}@${run.version}` === workflowTag) &&
      (!term ||
        [run.title, run.workflow, run.runId].some((value) => value.toLowerCase().includes(term))),
  );
  const runId =
    selection ??
    (snapshot
      ? defaultWorkflowRunId(groupWorkflowRuns(snapshot.workflows, runs, snapshot.questions))
      : null);
  const questions = snapshot?.questions.filter((question) => question.runId === runId) ?? [];

  return (
    <div data-slot="secondary-resource-body">
      {!panel && (
        <SegmentedControl<WorkbenchTab>
          optimistic={false}
          variant="text"
          ariaLabel={gt("Workflow workbench")}
          items={[
            { id: "runs", label: <T>Runs</T> },
            { id: "definitions", label: <T>Definitions</T> },
          ]}
          value={tab}
          onValueChange={setTab}
        />
      )}
      {!connected && (
        <p role="status">
          <T>Waiting for the environment connection…</T>
        </p>
      )}
      {connected && enabled === undefined && (
        <p role="status">
          <T>Loading…</T>
        </p>
      )}
      {connected && enabled === false && (
        <section className="space-y-2" aria-label={gt("Workflow runtime")}>
          <p>
            <T>
              Workflows are off on this host. Enabling the view does not start the host runtime.
            </T>
          </p>
          {canWriteSettings ? (
            <WorkflowConfirmation
              label={<T>Enable workflows on this host</T>}
              description={
                <T>
                  Existing workflow definitions are trusted code and can execute with the host’s
                  access. Enable the runtime on this host?
                </T>
              }
              disabled={runtimeChange.pending}
              onConfirm={() =>
                void runtimeChange.run(() =>
                  updateSettings({ environmentId, input: { patch: { workflowsEnabled: true } } }),
                )
              }
            />
          ) : (
            <p>
              <T>Someone with permission to change host settings must enable it.</T>
            </p>
          )}
          {runtimeChange.error && <p role="alert">{runtimeChange.error}</p>}
        </section>
      )}
      {workflowTag && (
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="min-w-0 font-medium wrap-anywhere">{workflowTag}</span>
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() => {
              setWorkflowTag(null);
              setSelection(null);
              setSearch("");
            }}
          >
            <T>All workflows</T>
          </Button>
        </div>
      )}
      {mountDefinitions && (
        <Activity mode={ready ? "visible" : "hidden"}>
          <WorkflowDefinitions
            workflowTag={workflowTag}
            onChangeWorkflow={(tag) => {
              setSelection(null);
              setSearch("");
              setWorkflowTag(tag);
            }}
            environmentId={environmentId}
            connected={ready}
            onInspect={(id) => {
              setSearch("");
              setSelection(id);
              setTab("runs");
              showRuns?.();
            }}
          />
        </Activity>
      )}
      {!definitions && enabled !== false && (
        <>
          {!totals && !workflowTag && !term && <WorkbenchQueryFeedback query={counts} />}
          {!snapshot && <WorkbenchQueryFeedback query={live} />}
          {snapshot && (
            <WorkflowRunHistory
              key={workflowTag ?? "recent"}
              runs={runs}
              sourceCount={snapshot.runs.length}
              runId={runId}
              search={search}
              setSearch={(value) => {
                setSelection(null);
                setSearch(value);
              }}
              choose={setSelection}
              filtered={workflowTag !== null}
              hasDefinitions={snapshot.workflows.length > 0}
              totals={totals}
            />
          )}
          {runId !== null && (
            <WorkflowRunDetail
              key={runId}
              environmentId={environmentId}
              runId={runId}
              questions={questions}
              connected={ready && live.isSuccess}
            />
          )}
        </>
      )}
    </div>
  );
}

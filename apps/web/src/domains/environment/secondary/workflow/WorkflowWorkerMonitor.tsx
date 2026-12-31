import { useEffect, useRef } from "react";
import { T } from "gt-react";
import * as Option from "effect/Option";
import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import type { ExecutionThreadProjection } from "@exodus/contracts/execution";
import { ThreadId, type EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { WorkflowStep } from "@exodus/contracts/workflow";
import { useEnvironmentScope } from "~/environments/access";
import { useAssistantMessageText, useQuietThreadShells } from "~/environments/entities";
import { useEnvironmentThread } from "~/environments/threads";
import { WorkflowModelMarks } from "./WorkflowModelMarks";

const activeTools = {
  dynamic_tool: <T>Using a tool</T>,
  command_execution: <T>Running a command</T>,
  file_search: <T>Searching files</T>,
  web_search: <T>Searching the web</T>,
  file_change: <T>Editing files</T>,
  user_input_request: <T>Waiting for input</T>,
} as const;

function exactRun(projection: ExecutionThreadProjection | null, step: WorkflowStep) {
  if (projection?.thread.id !== step.threadId || !step.modelEvidence?.runId) return undefined;
  return projection.runs.find(
    (run) => run.id === step.modelEvidence?.runId && run.threadId === step.threadId,
  );
}

/** Only publicly displayed assistant messages belonging to the exact local Run. */
export function selectWorkerMonitor(
  projection: ExecutionThreadProjection | null,
  step: WorkflowStep,
) {
  const run = exactRun(projection, step);
  if (!projection || !run) return null;
  const rows = projection.visibleTurnItems.filter(
    (row) =>
      row.visibility === "local" &&
      row.sourceThreadId === step.threadId &&
      row.item.threadId === step.threadId &&
      row.item.runId === run.id,
  );
  const assistant = rows.findLast((row) => row.item.type === "assistant_message");
  const item = assistant?.item;
  const message = item?.type === "assistant_message" ? item : undefined;
  const body = message?.textOmitted
    ? projection.messages.find(
        (value) =>
          value.id === message.messageId &&
          value.role === "assistant" &&
          value.threadId === step.threadId &&
          value.runId === run.id,
      )?.text
    : message?.text;
  const root = projection.attempts.find(
    (attempt) => attempt.id === run.activeAttemptId && attempt.runId === run.id,
  )?.rootNodeId;
  const tools = rows.filter(
    ({ item }) =>
      (item.status === "running" || item.status === "pending" || item.status === "waiting") &&
      Object.hasOwn(activeTools, item.type) &&
      run.completedAt === null &&
      run.activeAttemptId !== null &&
      ((root !== undefined &&
        projection.nodes.some(
          (node) => node.id === item.nodeId && node.rootNodeId === root && node.runId === run.id,
        )) ||
        projection.providerTurns.some(
          (turn) => turn.id === item.providerTurnId && turn.runAttemptId === run.activeAttemptId,
        )),
  );
  const tool = tools.at(-1)?.item.type;
  return {
    itemId: assistant?.sourceItemId,
    body,
    tool: tool && Object.hasOwn(activeTools, tool) ? (tool as keyof typeof activeTools) : undefined,
  };
}

function excerpt(text: string) {
  const tail = text.slice(-400).trim().replace(/\s+/g, " ");
  const glyphs = Array.from(tail);
  return text.length > 400 || glyphs.length > 180 ? "…" + glyphs.slice(-180).join("") : tail;
}

/** Observe existing shell run receipts rather than guessing models or polling. */
export function WorkflowRunEvidenceRefresh({
  environmentId,
  runId,
  steps,
  refresh,
}: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly steps: readonly WorkflowStep[];
  readonly refresh: () => void;
}) {
  const allowed = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const active = steps.filter(
    (step) =>
      step.kind === "agent" &&
      step.status === "running" &&
      step.environmentId === null &&
      step.threadId !== null,
  );
  const shells = useQuietThreadShells(
    allowed
      ? {
          environmentId,
          threadIds: active.map((step) => ThreadId.make(step.threadId!)).sort(),
        }
      : null,
  );
  const receipt = JSON.stringify(
    shells.flatMap((shell) => {
      const origin = shell.workflowRun;
      if (
        !origin ||
        origin.runId !== runId ||
        origin.environmentId !== environmentId ||
        !active.some((step) => step.name === origin.step && step.threadId === shell.id) ||
        !shell.latestRun?.startedAt
      )
        return [];
      return [
        [
          shell.id,
          shell.latestRun.runId,
          shell.latestRun.status,
          shell.latestRun.startedAt,
          shell.runtime?.activeRunId,
          shell.runtime?.status,
        ],
      ];
    }),
  );
  const prior = useRef("");
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- invalidate the Host workflow detail query when the scoped execution receipt changes
  useEffect(() => {
    if (prior.current === receipt) return;
    prior.current = receipt;
    if (allowed && receipt !== "[]") refresh();
  }, [allowed, receipt, refresh]);
  return null;
}

export function WorkflowWorkerMonitor({
  environmentId,
  step,
  connected,
  refresh,
}: {
  readonly environmentId: EnvironmentId | undefined;
  readonly step: WorkflowStep;
  readonly connected: boolean;
  readonly refresh?: (() => void) | undefined;
}) {
  const allowed = useEnvironmentScope(environmentId ?? null, AuthOrchestrationReadScope);
  const ref =
    allowed && connected && environmentId && step.environmentId === null && step.threadId
      ? { environmentId, threadId: ThreadId.make(step.threadId) }
      : null;
  const state = useEnvironmentThread(ref?.environmentId ?? null, ref?.threadId ?? null, {
    quiet: true,
  });
  const projection =
    ref && state.status === "live" && Option.isNone(state.error)
      ? Option.getOrNull(state.data)
      : null;
  // The native run can start after the workflow step attaches its thread.
  // Its observed identity only invalidates the authoritative receipt; it does
  // not authorize showing content from an unbound Run.
  const candidate =
    projection?.thread.id === ref?.threadId
      ? projection?.runs.findLast((run) => run.threadId === ref?.threadId && run.startedAt !== null)
      : undefined;
  const receipt = candidate
    ? JSON.stringify([step.name, step.attempts, candidate.id, candidate.activeAttemptId])
    : "";
  const prior = useRef("");
  const candidateId = candidate?.id;
  const verifiedId = step.modelEvidence?.runId;
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- reconcile the authoritative Host query with a new thread Run receipt, not local React state
  useEffect(() => {
    if (!receipt || prior.current === receipt) return;
    prior.current = receipt;
    if (candidateId !== verifiedId) refresh?.();
  }, [receipt, candidateId, verifiedId, refresh, prior]);
  const selected = selectWorkerMonitor(projection, step);
  const liveText = useAssistantMessageText(selected ? ref : null, selected?.itemId);
  const text = excerpt(liveText ?? selected?.body ?? "");
  return (
    <div data-slot="workflow-worker-monitor">
      <div data-slot="workflow-worker-monitor-heading">
        {step.modelEvidence && <WorkflowModelMarks evidence={[step.modelEvidence]} showNames />}
        <span data-slot="workflow-worker-monitor-status">
          <i data-live={!!selected || undefined} />
          <T>Worker activity</T>
        </span>
      </div>
      {!ref ? (
        <p>
          <T>Live activity unavailable</T>
        </p>
      ) : !selected ? (
        <p>
          <T>Waiting for run activity…</T>
        </p>
      ) : (
        <>
          {text ? (
            <blockquote>{text}</blockquote>
          ) : (
            <p>
              <T>No public update yet</T>
            </p>
          )}
          {selected.tool && (
            <div data-slot="workflow-worker-tool">{activeTools[selected.tool]}</div>
          )}
        </>
      )}
    </div>
  );
}

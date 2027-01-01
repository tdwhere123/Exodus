import { WorkflowPlanEditor, readPlan } from "./WorkflowPlanEditor";
import { WorkflowGraph } from "./WorkflowGraph";
import { selectActiveBots } from "@exodus/client-runtime/bot";
import { grantKey } from "@exodus/client-runtime/protocol/projection";
import { AuthOrchestrationOperateScope, AuthTerminalOperateScope } from "@exodus/contracts/access";
import { ProjectId, type BotId, type EnvironmentId } from "@exodus/contracts/protocol/identity";
import type {
  WorkflowDefinitionChangeResult,
  WorkflowDefinitionFile,
  WorkflowDefinitionProblem,
  WorkflowPlan,
  WorkflowRemoteReadApproval,
} from "@exodus/contracts/workflow";
import { T, msg, Var, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { randomUUID } from "~/host/identity/clientIds";
import { useProjects } from "~/environments/entities";
import { useExodusDomainProjection } from "~/environments/exodus";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/rpc/environmentQuery";
import { serverEnvironment } from "~/environments/server";
import { useEnvironmentScope } from "~/environments/access";
import { useAtomCommand } from "~/rpc/atomHooks";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { Textarea } from "~/ui/primitives/textarea";
import { useWorkbenchMutation, WorkbenchQueryFeedback } from "../WorkbenchControls";
import { WorkflowConfirmation } from "./WorkflowConfirmation";

const DEFINITION_FILE_NAME = /^[A-Za-z0-9_][\w.-]*\.(?:ts|mts|js|mjs)$/u;
const STARTER_DEFINITION = `Exodus.workflow("draft", { version: 1, payload: Schema.Struct({}) }, () =>
  Exodus.step("note", { returns: Schema.Void }, Effect.void),
)
`;

function workflowStartName(entry: string): {
  readonly workflow: string;
  readonly version?: number;
} {
  const split = entry.lastIndexOf("@");
  if (split <= 0) return { workflow: entry };
  const version = Number(entry.slice(split + 1));
  return {
    workflow: entry.slice(0, split),
    ...(Number.isInteger(version) ? { version } : {}),
  };
}

function DefinitionProblems({
  problems,
}: {
  readonly problems: ReadonlyArray<WorkflowDefinitionProblem>;
}) {
  if (problems.length === 0) return null;
  return (
    <ul role="alert" className="space-y-1 text-(color:--ex-error)">
      {problems.map((problem) => (
        <li
          key={`${problem.file ?? ""}:${problem.line ?? ""}:${problem.message}`}
          className="wrap-anywhere"
        >
          {problem.file && (
            <code>
              {[problem.file, problem.line].filter((part) => part !== undefined).join(":")}{" "}
            </code>
          )}
          {problem.message}
        </li>
      ))}
    </ul>
  );
}

export function WorkflowDefinitions({
  workflowTag,
  onChangeWorkflow,
  onInspect,
  environmentId,
  connected,
}: {
  readonly environmentId: EnvironmentId;
  readonly connected: boolean;
  readonly workflowTag: string | null;
  readonly onChangeWorkflow: (tag: string | null) => void;
  readonly onInspect: (id: string | null) => void;
}) {
  const resolve = useMessages();
  const query = useEnvironmentQuery(
    serverEnvironment.workflowDefinition({ environmentId, input: {} }),
    resolve,
  );
  const canWrite = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const save = useAtomCommand(serverEnvironment.saveWorkflowDefinition, { reportFailure: false });
  const remove = useAtomCommand(serverEnvironment.deleteWorkflowDefinition, {
    reportFailure: false,
  });
  const mutation = useWorkbenchMutation(query.refresh);
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<"new" | "edit" | null>(null);
  const [receipt, setReceipt] = useState<WorkflowDefinitionChangeResult | null>(null);

  if (!query.isSuccess || query.data === null) return <WorkbenchQueryFeedback query={query} />;
  const definitions = query.data;
  const file = workflowTag
    ? definitions.files.find((entry) => entry.workflows.includes(workflowTag))
    : (definitions.files.find(({ name }) => name === selected) ?? definitions.files[0]);
  const writable = connected && canWrite && !query.isPending && !mutation.pending;
  const plan = file?.name.endsWith(".flow.json") ? readPlan(file.source) : null;
  const creating = !file && !definitions.single && canWrite;
  const editing = draft !== null || creating;
  if (workflowTag && !file) {
    return (
      <div role="status">
        <T>This workflow version is no longer registered.</T>
        {definitions.problem && <p role="alert">{definitions.problem}</p>}
        <DefinitionProblems problems={definitions.problems} />
      </div>
    );
  }

  return (
    <section className="space-y-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        {!definitions.single && !creating && (
          <>
            <Button
              disabled={!writable}
              size="compact"
              variant="secondary"
              onClick={() => setDraft(draft ? null : "new")}
            >
              {draft ? <T>Close editor</T> : <T>New workflow</T>}
            </Button>
            {plan && !plan.remoteReadTarget && !draft && (
              <Button
                disabled={!writable}
                size="compact"
                variant="ghost-muted"
                onClick={() => setDraft("edit")}
              >
                <T>Edit as new version</T>
              </Button>
            )}
          </>
        )}
        {file && !draft && (workflowTag || file.workflows.length === 1) && (
          <Button
            size="compact"
            variant="ghost-muted"
            onClick={() => {
              onChangeWorkflow(workflowTag ?? file.workflows[0] ?? null);
              onInspect(null);
            }}
          >
            <T>View recent runs</T>
          </Button>
        )}
      </div>
      {editing && (
        <WorkflowPlanEditor
          key={draft === "edit" ? file?.name : "new"}
          environmentId={environmentId}
          initial={draft === "edit" ? plan : null}
          disabled={!writable}
          onSave={(name, source) =>
            void mutation.run(async () => {
              setReceipt(null);
              const result = await save({ environmentId, input: { name, source } });
              if (result._tag === "Success") {
                setReceipt(result.value);
                if (result.value.changed && !result.value.problems.length) {
                  const saved = readPlan(source);
                  if (saved) onChangeWorkflow(`${saved.name}@${saved.version}`);
                  setSelected(name);
                  setDraft(null);
                }
              }
              return result;
            })
          }
        />
      )}
      {!draft && (
        <>
          {definitions.problem && <p role="alert">{definitions.problem}</p>}
          <DefinitionProblems problems={definitions.problems} />
          {!file ? (
            !creating ? (
              <p>
                <T>No workflow definition files.</T>
              </p>
            ) : (
              <details>
                <summary>
                  <T>Advanced · Create from source</T>
                </summary>
                <CreateDefinitionForm
                  disabled={!writable}
                  onCreate={(name, source) =>
                    mutation.run(async () => {
                      setReceipt(null);
                      const result = await save({ environmentId, input: { name, source } });
                      if (result._tag === "Success") {
                        setReceipt(result.value);
                        setSelected(name);
                        setDraft(null);
                      }
                      return result;
                    })
                  }
                />
              </details>
            )
          ) : (
            <>
              {!workflowTag && (
                <select
                  className="w-full truncate text-xs"
                  aria-label={resolve(msg("Host workflow definitions"))}
                  value={file.name}
                  disabled={mutation.pending}
                  onChange={(event) => {
                    setSelected(event.target.value);
                    setReceipt(null);
                  }}
                >
                  {definitions.files.map((entry) => (
                    <option key={entry.name} value={entry.name}>
                      {entry.workflows.join(", ") || entry.name}
                    </option>
                  ))}
                </select>
              )}
              <DefinitionProblems problems={file.problems} />
              {plan ? (
                <WorkflowGraph key={file.name} nodes={plan.nodes} />
              ) : (
                <details key={file.name}>
                  <summary>
                    <T>Advanced · Source code</T>
                  </summary>
                  <DefinitionEditor
                    key={file.name}
                    file={file}
                    readOnly={!canWrite}
                    writable={writable}
                    canDelete={!definitions.single}
                    onSave={(source) =>
                      mutation.run(async () => {
                        setReceipt(null);
                        const result = await save({
                          environmentId,
                          input: { name: file.name, source },
                        });
                        if (result._tag === "Success") setReceipt(result.value);
                        return result;
                      })
                    }
                    onDelete={() =>
                      void mutation.run(async () => {
                        setReceipt(null);
                        const result = await remove({ environmentId, input: { name: file.name } });
                        if (result._tag === "Success") setReceipt(result.value);
                        return result;
                      })
                    }
                  />
                </details>
              )}
            </>
          )}
          {!!file?.workflows.length && (
            <WorkflowStartForm
              onInspect={onInspect}
              key={workflowTag ?? file?.name}
              environmentId={environmentId}
              names={workflowTag ? [workflowTag] : (file?.workflows ?? [])}
              plan={plan}
              structured={file.name.endsWith(".flow.json")}
              loadedPlanDigest={file.loadedPlanDigest}
              disabled={!connected || mutation.pending || query.isPending}
            />
          )}
        </>
      )}
      {mutation.pending && (
        <p role="status">
          <T>Waiting for the server…</T>
        </p>
      )}
      {mutation.error && <p role="alert">{mutation.error}</p>}
      {receipt && (
        <div>
          <p role="status">
            {receipt.changed ? (
              receipt.problems.length > 0 ? (
                <T>File changed. The server reported definition problems.</T>
              ) : (
                <T>File changed.</T>
              )
            ) : (
              <T>The server left the file unchanged.</T>
            )}
          </p>
          <DefinitionProblems problems={receipt.problems} />
        </div>
      )}
    </section>
  );
}

function DefinitionEditor({
  file,
  readOnly,
  writable,
  canDelete,
  onSave,
  onDelete,
}: {
  readonly file: WorkflowDefinitionFile;
  readonly readOnly: boolean;
  readonly writable: boolean;
  readonly canDelete: boolean;
  readonly onSave: (source: string) => Promise<boolean>;
  readonly onDelete: () => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState<{ readonly original: string; readonly source: string } | null>(
    null,
  );
  const source = draft?.source ?? file.source;
  const changedOnHost =
    draft !== null && draft.original !== file.source && draft.source !== file.source;

  return (
    <div data-slot="secondary-resource-card">
      <h3 className="font-medium">{file.name}</h3>
      {file.workflows.length > 0 && <p>{file.workflows.join(", ")}</p>}
      <DefinitionProblems problems={file.problems} />
      <Textarea
        aria-label={gt("Workflow source for {file}", { file: file.name })}
        spellCheck={false}
        readOnly={!writable}
        rows={10}
        value={source}
        onChange={(event) =>
          setDraft({
            original: draft !== null && draft.source !== file.source ? draft.original : file.source,
            source: event.currentTarget.value,
          })
        }
      />
      {changedOnHost && (
        <div role="alert">
          <p>
            <T>This file changed on the host while you were editing.</T>
          </p>
          <Button size="compact" variant="outline" onClick={() => setDraft(null)}>
            <T>Use host version</T>
          </Button>
        </div>
      )}
      {!readOnly && (
        <div className="flex flex-wrap gap-2">
          <WorkflowConfirmation
            label={<T>Save definition</T>}
            description={
              <T>
                Save <Var>{file.name}</Var>? Workflow code can execute with the server’s host
                access.
              </T>
            }
            disabled={!writable || changedOnHost || source === file.source}
            onConfirm={() => void onSave(source)}
          />
          {canDelete && (
            <WorkflowConfirmation
              label={<T>Delete definition</T>}
              description={
                <T>
                  Delete <Var>{file.name}</Var> from the host?
                </T>
              }
              disabled={!writable}
              destructive
              onConfirm={onDelete}
            />
          )}
        </div>
      )}
    </div>
  );
}

function CreateDefinitionForm({
  disabled,
  onCreate,
}: {
  readonly disabled: boolean;
  readonly onCreate: (name: string, source: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const [name, setName] = useState("draft.ts");
  const [source, setSource] = useState(STARTER_DEFINITION);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled) return;
        if (!DEFINITION_FILE_NAME.test(name)) {
          setError(gt("Use a file name like draft.ts."));
          return;
        }
        setError(null);
        void onCreate(name, source);
      }}
    >
      <Input
        value={name}
        onChange={(event) => setName(event.currentTarget.value)}
        aria-label={gt("Definition file name")}
      />
      <Textarea
        value={source}
        onChange={(event) => setSource(event.currentTarget.value)}
        aria-label={gt("Definition source")}
        rows={6}
      />
      {error ? <p role="alert">{error}</p> : null}
      <Button type="submit" size="sm" variant="secondary" disabled={disabled}>
        <T>Create definition</T>
      </Button>
    </form>
  );
}

function WorkflowStartForm({
  onInspect,
  environmentId,
  names,
  plan,
  structured,
  loadedPlanDigest,
  disabled,
}: {
  readonly environmentId: EnvironmentId;
  readonly names: readonly string[];
  readonly plan: WorkflowPlan | null;
  readonly structured: boolean;
  readonly loadedPlanDigest: string | undefined;
  readonly onInspect: (id: string) => void;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const canStart = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const start = useAtomCommand(serverEnvironment.startWorkflow, { reportFailure: false });
  const state = useExodusDomainProjection(environmentId, ["bots", "grants"]).state;
  const bots = selectActiveBots(state);
  const projects = useProjects().filter(
    (project) =>
      project.environmentId === environmentId &&
      project.isScratch !== true &&
      project.archivedAt == null,
  );
  const [workflow, setWorkflow] = useState(names[0] ?? "");
  const [payload, setPayload] = useState("{}");
  const [starting, setStarting] = useState(false);
  const [started, setStarted] = useState<string | null>(null);
  const [attempt, setAttempt] = useState<{ request: string; key: string } | null>(null);
  const [botId, setBotId] = useState<string>("");
  const [projectId, setProjectId] = useState<string>("");
  const [notice, setNotice] = useState<string | null>(null);
  const assignedBotId = plan !== null ? (plan.botId ?? "") : botId;
  const assignedProjectId = plan !== null ? (plan.projectId ?? "") : projectId;
  const assignedBot = bots.find((bot) => bot.botId === assignedBotId);
  const assignedProject = projects.find((project) => project.id === assignedProjectId);
  const frozenScopeUnavailable =
    plan !== null &&
    ((assignedBotId !== "" && assignedBot === undefined) ||
      (assignedProjectId !== "" &&
        (assignedProject === undefined ||
          state.grants[grantKey(assignedBotId, assignedProjectId)]?.status === "revoked")));
  const remote = plan?.remoteReadTarget;
  const selected = workflowStartName(workflow.trim());
  const remoteApproval: WorkflowRemoteReadApproval | undefined =
    remote &&
    loadedPlanDigest &&
    plan?.name === selected.workflow &&
    plan.version === selected.version
      ? { target: remote, planDigest: loadedPlanDigest }
      : undefined;
  const planUnavailable = structured && (plan === null || loadedPlanDigest === undefined);
  const startDisabled =
    disabled ||
    !canStart ||
    starting ||
    !names.includes(workflow) ||
    frozenScopeUnavailable ||
    planUnavailable ||
    (remote !== undefined && remoteApproval === undefined);
  function startSelected(approval?: WorkflowRemoteReadApproval) {
    if (
      startDisabled ||
      (remote !== undefined && !approval) ||
      (remote === undefined && approval !== undefined)
    )
      return;
    let input;
    try {
      input = JSON.parse(payload);
    } catch {
      setNotice(gt("Invalid JSON"));
      return;
    }
    if (selected.workflow.length === 0) return;
    setNotice(null);
    setStarting(true);
    setStarted(null);
    const request = JSON.stringify([
      workflow,
      input,
      assignedBotId,
      assignedProjectId,
      approval ?? null,
    ]);
    const pending = attempt?.request === request ? attempt : { request, key: randomUUID() };
    setAttempt(pending);
    void start({
      environmentId,
      input: {
        workflow: selected.workflow,
        input,
        idempotencyKey: pending.key,
        responsibleBotId: assignedBotId.length > 0 ? (assignedBotId as BotId) : null,
        projectId: assignedProjectId.length > 0 ? ProjectId.make(assignedProjectId) : null,
        ...(selected.version === undefined ? {} : { version: selected.version }),
        ...(approval === undefined ? {} : { remoteReadApproval: approval }),
      },
    }).then((result) => {
      setStarting(false);
      if (result._tag === "Success") {
        setAttempt(null);
        setStarted(result.value.runId);
      }
      setNotice(
        result._tag === "Success"
          ? gt("Started {run}.", { run: result.value.runId })
          : result._tag === "Failure"
            ? formatEnvironmentQueryError(result.cause, resolve)
            : gt("Could not start the workflow."),
      );
    });
  }
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (remote === undefined) startSelected();
      }}
    >
      <h3 className="font-medium">
        <T>Start a workflow</T>
      </h3>

      <select
        value={workflow}
        onChange={(event) => setWorkflow(event.target.value)}
        aria-label={gt("Workflow")}
      >
        {names.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
      <details open={remote ? true : undefined}>
        <summary>
          <T>Workflow input JSON</T>
        </summary>
        <Textarea
          value={payload}
          aria-label={gt("Workflow input JSON")}
          onChange={(e) => setPayload(e.target.value)}
        />
      </details>
      {planUnavailable && (
        <p role="alert">
          <T>
            The loaded workflow version could not be verified. Refresh its definition before
            starting.
          </T>
        </p>
      )}
      {plan !== null ? (
        <>
          <p className="text-xs">
            <T>Responsible Bot</T> · {assignedBot?.name ?? (assignedBotId || gt("None"))}
          </p>
          {remote ? (
            <>
              <p>
                <T>Paired Host</T> · {remote.environmentId}
              </p>
              <p>
                <T>Read-only project</T> · {remote.remoteProjectId}
              </p>
              <p>
                <T>Paired Host model</T>
              </p>
              <details open>
                <summary>
                  <T>Review step instructions and plan identity</T>
                </summary>
                <p className="break-all">{loadedPlanDigest}</p>
                <ol>
                  {plan.nodes.map((node) => (
                    <li key={node.id}>
                      <strong>
                        {node.id} · {node.kind}
                      </strong>
                      <p>{node.parameter}</p>
                    </li>
                  ))}
                </ol>
              </details>
            </>
          ) : (
            <p className="text-xs">
              <T>Project scope</T> ·{" "}
              {assignedProject?.title ?? (assignedProjectId || gt("Personal workspace"))}
            </p>
          )}
          {frozenScopeUnavailable && (
            <p role="status">
              <T>The reviewed scope is no longer available.</T>
            </p>
          )}
        </>
      ) : !structured ? (
        <>
          <label className="flex flex-col gap-1 text-xs">
            <T>Responsible Bot</T>
            <select
              value={botId}
              aria-label={gt("Responsible Bot")}
              onChange={(event) => setBotId(event.currentTarget.value)}
            >
              <option value="">{gt("None")}</option>
              {bots.map((bot) => (
                <option key={bot.botId} value={bot.botId}>
                  {bot.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs">
            <T>Project</T>
            <select
              value={projectId}
              aria-label={gt("Project")}
              onChange={(event) => setProjectId(event.currentTarget.value)}
            >
              <option value="">{gt("None")}</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.title}
                </option>
              ))}
            </select>
          </label>
        </>
      ) : null}
      {notice ? <p role="status">{notice}</p> : null}
      {started && (
        <Button
          type="button"
          variant="ghost-muted"
          size="compact"
          onClick={() => onInspect(started)}
        >
          <T>Run history</T>
        </Button>
      )}
      {remote ? (
        <WorkflowConfirmation
          key={JSON.stringify([workflow, payload, remoteApproval])}
          label={<T>Start read-only run</T>}
          disabled={startDisabled}
          description={
            <T>
              Start one run of <Var>{workflow}</Var> on <Var>{remote.environmentId}</Var> for
              read-only project <Var>{remote.remoteProjectId}</Var>. Current access and budget
              limits still apply. This does not authorize future scheduled runs.
            </T>
          }
          onConfirm={() => {
            if (remoteApproval) startSelected(remoteApproval);
          }}
        />
      ) : (
        <Button type="submit" size="sm" variant="secondary" disabled={startDisabled}>
          <T>Start workflow</T>
        </Button>
      )}
    </form>
  );
}

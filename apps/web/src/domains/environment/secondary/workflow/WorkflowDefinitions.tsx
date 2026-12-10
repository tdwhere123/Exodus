import { selectActiveBots } from "@exodus/client-runtime/bot";
import { AuthOrchestrationOperateScope, AuthTerminalOperateScope } from "@exodus/contracts/access";
import { ProjectId, type BotId, type EnvironmentId } from "@exodus/contracts/protocol/identity";
import type {
  WorkflowDefinitionChangeResult,
  WorkflowDefinitionFile,
  WorkflowDefinitionProblem,
} from "@exodus/contracts/workflow";
import { T, Var, useGT, useMessages } from "gt-react";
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
const STARTER_DEFINITION = `T3.workflow("draft", { version: 1, payload: Schema.Struct({}) }, () =>
  T3.step("note", { returns: Schema.Void }, Effect.void),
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
  environmentId,
  connected,
}: {
  readonly environmentId: EnvironmentId;
  readonly connected: boolean;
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
  const [receipt, setReceipt] = useState<WorkflowDefinitionChangeResult | null>(null);

  if (!query.isSuccess || query.data === null) return <WorkbenchQueryFeedback query={query} />;
  const definitions = query.data;
  const file = definitions.files.find(({ name }) => name === selected) ?? definitions.files[0];
  const writable = connected && canWrite && !query.isPending && !mutation.pending;

  return (
    <section className="space-y-3">
      <h2 className="font-semibold">
        <T>Host workflow definitions</T>
      </h2>
      <p className="text-sm wrap-anywhere text-(color:--ex-text-muted)">{definitions.directory}</p>
      {definitions.problem && <p role="alert">{definitions.problem}</p>}
      <DefinitionProblems problems={definitions.problems} />
      {!file ? (
        definitions.single ? (
          <p>
            <T>No workflow definition files.</T>
          </p>
        ) : (
          <CreateDefinitionForm
            disabled={!writable}
            onCreate={(name, source) =>
              mutation.run(async () => {
                setReceipt(null);
                const result = await save({ environmentId, input: { name, source } });
                if (result._tag === "Success") {
                  setReceipt(result.value);
                  setSelected(name);
                }
                return result;
              })
            }
          />
        )
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            {definitions.files.map(({ name }) => (
              <Button
                key={name}
                size="compact"
                variant={file.name === name ? "secondary" : "ghost-muted"}
                aria-pressed={file.name === name}
                disabled={mutation.pending}
                onClick={() => {
                  setSelected(name);
                  setReceipt(null);
                }}
              >
                {name}
              </Button>
            ))}
          </div>
          <DefinitionEditor
            key={file.name}
            file={file}
            readOnly={!canWrite}
            writable={writable}
            canDelete={!definitions.single}
            onSave={(source) =>
              mutation.run(async () => {
                setReceipt(null);
                const result = await save({ environmentId, input: { name: file.name, source } });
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
        </>
      )}
      <WorkflowStartForm
        environmentId={environmentId}
        names={definitions.files.flatMap((entry) => entry.workflows)}
        disabled={!connected || mutation.pending}
      />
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
        if (!DEFINITION_FILE_NAME.test(name)) {
          setError(gt("Use a file name like draft.ts."));
          return;
        }
        setError(null);
        void onCreate(name, source);
      }}
    >
      <p>
        <T>This folder has no workflow files. Create one to enable a definition.</T>
      </p>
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
  environmentId,
  names,
  disabled,
}: {
  readonly environmentId: EnvironmentId;
  readonly names: readonly string[];
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const canStart = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const start = useAtomCommand(serverEnvironment.startWorkflow, { reportFailure: false });
  const bots = selectActiveBots(useExodusDomainProjection(environmentId).state);
  const projects = useProjects().filter(
    (project) => project.environmentId === environmentId && project.isScratch !== true,
  );
  const [workflow, setWorkflow] = useState(names[0] ?? "");
  const [botId, setBotId] = useState<string>("");
  const [projectId, setProjectId] = useState<string>("");
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const selected = workflowStartName(workflow.trim());
        if (selected.workflow.length === 0) return;
        setNotice(null);
        void start({
          environmentId,
          input: {
            workflow: selected.workflow,
            idempotencyKey: randomUUID(),
            responsibleBotId: botId.length > 0 ? (botId as BotId) : null,
            projectId: projectId.length > 0 ? ProjectId.make(projectId) : null,
            ...(selected.version === undefined ? {} : { version: selected.version }),
          },
        }).then((result) => {
          setNotice(
            result._tag === "Success"
              ? gt("Started {run}.", { run: result.value.runId })
              : result._tag === "Failure"
                ? formatEnvironmentQueryError(result.cause, resolve)
                : gt("Could not start the workflow."),
          );
        });
      }}
    >
      <h3 className="font-medium">
        <T>Start a workflow</T>
      </h3>
      <p className="text-sm text-(color:--ex-text-muted)">
        <T>
          An authorized human can start a run. Answer a waiting question with an optional reason.
        </T>
      </p>
      <Input
        value={workflow}
        onChange={(event) => setWorkflow(event.currentTarget.value)}
        list="workflow-start-names"
        aria-label={gt("Workflow")}
        placeholder={gt("Workflow name")}
      />
      <datalist id="workflow-start-names">
        {names.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <label className="flex flex-col gap-1 text-sm">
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
      <label className="flex flex-col gap-1 text-sm">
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
      {notice ? <p role="status">{notice}</p> : null}
      <Button type="submit" size="sm" variant="secondary" disabled={disabled || !canStart}>
        <T>Start workflow</T>
      </Button>
    </form>
  );
}

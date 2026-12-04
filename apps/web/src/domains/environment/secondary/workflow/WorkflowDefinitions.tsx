import { AuthTerminalOperateScope } from "@exodus/contracts/access";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type {
  WorkflowDefinitionChangeResult,
  WorkflowDefinitionFile,
  WorkflowDefinitionProblem,
} from "@exodus/contracts/workflow";
import { T, Var, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "~/ui/primitives/button";
import { Textarea } from "~/ui/primitives/textarea";
import { useWorkbenchMutation, WorkbenchQueryFeedback } from "../WorkbenchControls";
import { WorkflowConfirmation } from "./WorkflowConfirmation";

function DefinitionProblems({
  problems,
}: {
  readonly problems: ReadonlyArray<WorkflowDefinitionProblem>;
}) {
  if (problems.length === 0) return null;
  return (
    <ul role="alert" className="space-y-1 text-(color:--ex-error)">
      {problems.map((problem, index) => (
        <li key={index} className="wrap-anywhere">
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
        <p>
          <T>No workflow definition files.</T>
        </p>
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

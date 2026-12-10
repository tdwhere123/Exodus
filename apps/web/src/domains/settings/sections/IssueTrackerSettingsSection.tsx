import {
  boundIssueTrackerScopes,
  issueTrackerBindingFor,
  issueTrackerBindings,
  issueTrackerBindInput,
  issueTrackerScopeOptions,
  issueTrackerSummary,
} from "@exodus/client-runtime/workspace/source-control";
import { AuthSettingsWriteScope } from "@exodus/contracts/access";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type {
  IssueTrackerConnection,
  IssueTrackerConnectionList,
} from "@exodus/contracts/workspace";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";

import { withUiCleanup } from "~/ui/withUiCleanup";
import { ensureLocalApi } from "~/host/localApi";
import { useProjects } from "~/environments/entities";
import { useEnvironment } from "~/environments/environments";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/rpc/environmentQuery";
import { useEnvironmentScope } from "~/environments/access";
import { issueTrackerEnvironment } from "~/environments/workspace/sourceControl";
import { useAtomCommand } from "~/rpc/atomHooks";
import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";

type Projects = ReturnType<typeof useProjects>;
type Apply = (send: () => Promise<AsyncResult.AsyncResult<unknown, unknown>>) => Promise<boolean>;

function TrackerBindingForm({
  tracker,
  environmentId,
  projects,
  bindings,
  disabled,
  apply,
}: {
  readonly tracker: IssueTrackerConnection;
  readonly environmentId: EnvironmentId;
  readonly projects: Projects;
  readonly bindings: IssueTrackerConnectionList["bindings"];
  readonly disabled: boolean;
  readonly apply: Apply;
}) {
  const gt = useGT();
  const bind = useAtomCommand(issueTrackerEnvironment.bindProject, { reportFailure: false });
  const [selected, setSelected] = useState("");
  const [draft, setDraft] = useState<{
    readonly projectId: string;
    readonly baseline: string;
    readonly scopes: ReadonlyArray<string>;
  } | null>(null);
  const project = projects.find((entry) => entry.id === selected);
  const existing = project ? bindings[project.id] : undefined;
  const bound = boundIssueTrackerScopes(tracker, existing);
  const baseline = JSON.stringify(existing ?? null);
  const scopes =
    draft?.projectId === selected && draft.baseline === baseline ? draft.scopes : bound;
  const options = issueTrackerScopeOptions(tracker, scopes);
  const changed = JSON.stringify(bound) !== JSON.stringify(scopes);
  const replaces = existing !== undefined && bound.length === 0;
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!project || disabled || !changed) return;
        await apply(async () => {
          if (
            replaces &&
            !(await ensureLocalApi().dialogs.confirm(
              gt("Replace the tracker binding for {project}?", { project: project.title }),
              { variant: "destructive" },
            ))
          )
            return AsyncResult.initial(false);
          const binding = issueTrackerBindingFor(tracker, bound, scopes);
          return bind({
            environmentId,
            input: issueTrackerBindInput(project.id, tracker, binding),
          });
        });
      }}
    >
      <label className="flex flex-wrap items-center gap-2">
        <T>Project</T>
        <select
          aria-label={gt("Project to bind")}
          value={selected}
          onChange={(event) => {
            setSelected(event.currentTarget.value);
            setDraft(null);
          }}
          disabled={disabled}
          className="rounded border border-border bg-background px-2 py-1"
        >
          <option value="">{gt("Select a project")}</option>
          {projects.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.title}
            </option>
          ))}
        </select>
      </label>
      {project && (
        <fieldset className="flex max-h-48 flex-col gap-1 overflow-auto" disabled={disabled}>
          <legend>{gt("Tracker scopes ({scopeName})", { scopeName: tracker.scopeNoun })}</legend>
          {options.map(({ key, name, addable }) => (
            <label key={key} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={scopes.includes(key)}
                disabled={!addable}
                onChange={(event) =>
                  setDraft({
                    projectId: project.id,
                    baseline,
                    scopes: event.currentTarget.checked
                      ? [...scopes, key]
                      : scopes.filter((scope) => scope !== key),
                  })
                }
              />
              {name}
            </label>
          ))}
        </fieldset>
      )}
      {project && existing && (
        <p>
          {gt("Current binding: {scope}", {
            scope: [existing.scope, ...(existing.additionalScopes ?? [])].join(", "),
          })}
        </p>
      )}
      {project && (
        <Button type="submit" size="xs" disabled={disabled || !changed}>
          {scopes.length === 0 ? <T>Remove project binding</T> : <T>Save project binding</T>}
        </Button>
      )}
    </form>
  );
}

function TrackerRow({
  tracker,
  environmentId,
  projects,
  bindings,
  canWrite,
  disabled,
  apply,
}: {
  readonly tracker: IssueTrackerConnection;
  readonly environmentId: EnvironmentId;
  readonly projects: Projects;
  readonly bindings: IssueTrackerConnectionList["bindings"];
  readonly canWrite: boolean;
  readonly disabled: boolean;
  readonly apply: Apply;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const connect = useAtomCommand(issueTrackerEnvironment.connect, { reportFailure: false });
  const [credential, setCredential] = useState("");
  const [addingAccount, setAddingAccount] = useState(false);
  const identity = {
    tracker: tracker.tracker,
    ...(tracker.accountId === undefined ? {} : { accountId: tracker.accountId }),
  };

  return (
    <div className="flex flex-col gap-2 px-3 pb-3">
      <FormRow
        label={tracker.displayName}
        description={issueTrackerSummary(tracker, bindings, resolve)}
      />
      {canWrite && (
        <form
          data-slot="settings-inline-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (disabled || !credential.trim()) return;
            const token = credential.trim();
            setCredential("");
            void apply(() =>
              connect({
                environmentId,
                input: addingAccount
                  ? { tracker: tracker.tracker, token, addAccount: true }
                  : { ...identity, token },
              }),
            );
          }}
        >
          <Input
            type="password"
            value={credential}
            onValueChange={setCredential}
            autoComplete="off"
            aria-label={tracker.credential.label}
            placeholder={tracker.credential.label}
            maxLength={4096}
            size="compact"
            disabled={disabled}
          />
          <Button type="submit" size="xs" disabled={disabled || !credential.trim()}>
            {addingAccount ? (
              <T>Add account</T>
            ) : tracker.connected ? (
              <T>Replace credential</T>
            ) : (
              <T>Connect</T>
            )}
          </Button>
          {tracker.connected && tracker.accountId === undefined && (
            <label className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={addingAccount}
                disabled={disabled}
                onChange={(event) => setAddingAccount(event.currentTarget.checked)}
              />
              <T>Add another account</T>
            </label>
          )}
          {tracker.connected && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={disabled}
              onClick={() =>
                void apply(async () => {
                  if (
                    !(await ensureLocalApi().dialogs.confirm(
                      gt("Disconnect {tracker} and remove its project bindings?", {
                        tracker: tracker.displayName,
                      }),
                      { variant: "destructive" },
                    ))
                  )
                    return AsyncResult.initial(false);
                  return connect({ environmentId, input: { ...identity, token: null } });
                })
              }
            >
              <T>Disconnect</T>
            </Button>
          )}
        </form>
      )}
      {tracker.connected && tracker.account !== null && canWrite && (
        <TrackerBindingForm
          tracker={tracker}
          environmentId={environmentId}
          projects={projects}
          bindings={bindings}
          disabled={disabled}
          apply={apply}
        />
      )}
    </div>
  );
}

export function IssueTrackerSettingsSection({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const resolve = useMessages();
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const connected = useEnvironment(environmentId)?.connection.phase === "connected";
  const projects = useProjects().filter(
    (entry) => entry.environmentId === environmentId && !entry.isScratch,
  );
  const query = useEnvironmentQuery(
    issueTrackerEnvironment.connections({ environmentId, input: {} }),
    resolve,
  );
  const active = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const apply: Apply = async (send) => {
    if (active.current) return false;
    active.current = true;
    setPending(true);
    setError(null);
    return withUiCleanup(
      async () => {
        const result = await send();
        if (result._tag === "Failure") setError(formatEnvironmentQueryError(result.cause, resolve));
        return AsyncResult.isSuccess(result);
      },
      () => {
        active.current = false;
        setPending(false);
      },
    );
  };

  const data = query.isSuccess ? query.data : null;
  const trackers = data ? [...data.trackers, ...(data.accounts ?? [])] : [];
  const bindings = issueTrackerBindings(data);
  return (
    <FormSection
      title={<T>Issue trackers</T>}
      action={
        <Button size="xs" variant="ghost" disabled={query.isPending} onClick={query.refresh}>
          <T>Refresh trackers</T>
        </Button>
      }
    >
      {query.isPending && (
        <p role="status">
          <T>Loading trackers…</T>
        </p>
      )}
      {(query.error || error) && (
        <p role="alert" data-slot="settings-inline-error-banner">
          {error ?? query.error}
        </p>
      )}
      {data && trackers.length === 0 && (
        <p>
          <T>No standalone trackers are available on this environment.</T>
        </p>
      )}
      {trackers.length > 0 && (
        <InsetGroup>
          {trackers.map((tracker) => (
            <TrackerRow
              key={`${tracker.tracker}:${tracker.accountId ?? ""}`}
              tracker={tracker}
              projects={projects}
              environmentId={environmentId}
              bindings={bindings}
              canWrite={canWrite}
              disabled={pending || query.isPending || !connected}
              apply={apply}
            />
          ))}
        </InsetGroup>
      )}
    </FormSection>
  );
}

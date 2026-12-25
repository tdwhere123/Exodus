import {
  boundIssueTrackerScopes,
  issueTrackerBindingFor,
  issueTrackerBindings,
  issueTrackerBindInput,
  issueTrackerScopeOptions,
  issueTrackerSummary,
} from "@exodus/client-runtime/workspace/source-control/issue/trackers";
import { AuthSettingsWriteScope } from "@exodus/contracts/access";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type {
  IssueTrackerConnection,
  IssueTrackerConnectionList,
} from "@exodus/contracts/workspace";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";

import { useEnvironmentScope } from "~/environments/access";
import { useProjects } from "~/environments/entities";
import { useEnvironment } from "~/environments/environments";
import { issueTrackerEnvironment } from "~/environments/workspace/issueTrackers";
import { ensureLocalApi } from "~/host/localApi";
import { useAtomCommand } from "~/rpc/atomHooks";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/rpc/environmentQuery";
import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { withUiCleanup } from "~/ui/withUiCleanup";

type Projects = ReturnType<typeof useProjects>;
type Apply = (send: () => Promise<AsyncResult.AsyncResult<unknown, unknown>>) => Promise<boolean>;

function BindingForm(p: {
  tracker: IssueTrackerConnection;
  environmentId: EnvironmentId;
  projects: Projects;
  bindings: IssueTrackerConnectionList["bindings"];
  disabled: boolean;
  apply: Apply;
}) {
  const { tracker, environmentId, projects, bindings, disabled, apply } = p;
  const gt = useGT();
  const bind = useAtomCommand(issueTrackerEnvironment.bindProject, { reportFailure: false });
  const [selected, setSelected] = useState("");
  const [draft, setDraft] = useState<{
    projectId: string;
    baseline: string;
    scopes: ReadonlyArray<string>;
  } | null>(null);
  const project = projects.find((e) => e.id === selected);
  const existing = project ? bindings[project.id] : undefined;
  const bound = boundIssueTrackerScopes(tracker, existing);
  const baseline = JSON.stringify(existing ?? null);
  const scopes =
    draft?.projectId === selected && draft.baseline === baseline ? draft.scopes : bound;
  const options = issueTrackerScopeOptions(tracker, scopes);
  const changed = JSON.stringify(bound) !== JSON.stringify(scopes);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!project || disabled || !changed) return;
    await apply(async () => {
      if (
        existing !== undefined &&
        bound.length === 0 &&
        !(await ensureLocalApi().dialogs.confirm(
          gt("Replace the tracker binding for {project}?", { project: project.title }),
          { variant: "destructive" },
        ))
      )
        return AsyncResult.initial(false);
      return bind({
        environmentId,
        input: issueTrackerBindInput(
          project.id,
          tracker,
          issueTrackerBindingFor(tracker, bound, scopes),
        ),
      });
    });
  };

  return (
    <form className="flex flex-col gap-2" onSubmit={onSubmit}>
      <label className="flex flex-wrap items-center gap-2">
        <T>Project</T>
        <select
          aria-label={gt("Project to bind")}
          value={selected}
          disabled={disabled}
          className="rounded border border-(--ex-border) bg-(--ex-canvas) px-2 py-1"
          onChange={(e) => {
            setSelected(e.currentTarget.value);
            setDraft(null);
          }}
        >
          <option value="">{gt("Select a project")}</option>
          {projects.map((pr) => (
            <option key={pr.id} value={pr.id}>
              {pr.title}
            </option>
          ))}
        </select>
      </label>
      {project ? (
        <>
          <fieldset className="flex max-h-48 flex-col gap-1 overflow-auto" disabled={disabled}>
            <legend>{gt("Tracker scopes ({scopeName})", { scopeName: tracker.scopeNoun })}</legend>
            {options.map(({ key, name, addable }) => (
              <label key={key} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={scopes.includes(key)}
                  disabled={!addable}
                  onChange={(e) =>
                    setDraft({
                      projectId: project.id,
                      baseline,
                      scopes: e.currentTarget.checked
                        ? [...scopes, key]
                        : scopes.filter((s) => s !== key),
                    })
                  }
                />
                {name}
              </label>
            ))}
          </fieldset>
          {existing ? (
            <p>
              {gt("Current binding: {scope}", {
                scope: [existing.scope, ...(existing.additionalScopes ?? [])].join(", "),
              })}
            </p>
          ) : null}
          <Button type="submit" size="xs" disabled={disabled || !changed}>
            {scopes.length === 0 ? <T>Remove project binding</T> : <T>Save project binding</T>}
          </Button>
        </>
      ) : null}
    </form>
  );
}

function TrackerRow(p: {
  tracker: IssueTrackerConnection;
  environmentId: EnvironmentId;
  projects: Projects;
  bindings: IssueTrackerConnectionList["bindings"];
  canWrite: boolean;
  disabled: boolean;
  apply: Apply;
}) {
  const { tracker, environmentId, canWrite, disabled, apply } = p;
  const gt = useGT();
  const resolve = useMessages();
  const connect = useAtomCommand(issueTrackerEnvironment.connect, { reportFailure: false });
  const [credential, setCredential] = useState("");
  const [addingAccount, setAddingAccount] = useState(false);
  const identity = {
    tracker: tracker.tracker,
    ...(tracker.accountId === undefined ? {} : { accountId: tracker.accountId }),
  };

  const onSave = (e: React.FormEvent) => {
    e.preventDefault();
    const token = credential.trim();
    if (disabled || !token) return;
    setCredential("");
    void apply(() =>
      connect({
        environmentId,
        input: addingAccount
          ? { tracker: tracker.tracker, token, addAccount: true }
          : { ...identity, token },
      }),
    );
  };

  const onDisconnect = () =>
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
    });

  return (
    <div className="flex flex-col gap-2 px-3 pb-3">
      <FormRow
        label={tracker.displayName}
        description={issueTrackerSummary(tracker, p.bindings, resolve)}
      />
      {canWrite ? (
        <form data-slot="settings-inline-form" onSubmit={onSave}>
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
          {tracker.connected && tracker.accountId === undefined ? (
            <label className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={addingAccount}
                disabled={disabled}
                onChange={(e) => setAddingAccount(e.currentTarget.checked)}
              />
              <T>Add another account</T>
            </label>
          ) : null}
          {tracker.connected ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={disabled}
              onClick={onDisconnect}
            >
              <T>Disconnect</T>
            </Button>
          ) : null}
        </form>
      ) : null}
      {tracker.connected && tracker.account !== null && canWrite ? <BindingForm {...p} /> : null}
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
  const projects = useProjects().filter((e) => e.environmentId === environmentId && !e.isScratch);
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
        const res = await send();
        if (res._tag === "Failure") setError(formatEnvironmentQueryError(res.cause, resolve));
        return AsyncResult.isSuccess(res);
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
  if (data && !trackers.length && !query.error && !error) return null;

  return (
    <FormSection
      title={<T>Project issues</T>}
      description={
        <T>
          Connect an account and link a project to see its issues and open issue links in Exodus.
        </T>
      }
      action={
        <Button size="xs" variant="ghost" disabled={query.isPending} onClick={query.refresh}>
          <T>Refresh sources</T>
        </Button>
      }
    >
      {query.isPending ? (
        <p role="status">
          <T>Loading sources…</T>
        </p>
      ) : null}
      {query.error || error ? (
        <p
          role="alert"
          className="mb-3.5 rounded-(--ex-radius-card) bg-(--ex-diff-del-bg) px-3.5 py-2.5 text-(--ex-error)"
          data-slot="settings-inline-error-banner"
        >
          {error ?? query.error}
        </p>
      ) : null}
      {trackers.length > 0 ? (
        <InsetGroup>
          {trackers.map((t) => (
            <TrackerRow
              key={`${t.tracker}:${t.accountId ?? ""}`}
              tracker={t}
              projects={projects}
              environmentId={environmentId}
              bindings={bindings}
              canWrite={canWrite}
              disabled={pending || query.isPending || !connected}
              apply={apply}
            />
          ))}
        </InsetGroup>
      ) : null}
    </FormSection>
  );
}

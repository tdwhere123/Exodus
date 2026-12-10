import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type {
  IssueCandidates,
  IssueDetail,
  IssueRef,
  IssueUpdateInput,
} from "@exodus/contracts/workspace";
import type { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import { issueEnvironment } from "~/environments/workspace/sourceControl";
import { useAtomCommand } from "~/rpc/atomHooks";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { WorkbenchQueryFeedback } from "../WorkbenchControls";

function FieldOptions({
  label,
  options,
  selected,
  limit,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly options: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly selected: ReadonlyArray<string>;
  readonly limit: number;
  readonly disabled: boolean;
  readonly onChange: (selected: ReadonlyArray<string>) => void;
}) {
  return (
    <fieldset className="flex flex-col gap-1" disabled={disabled}>
      <legend>{label}</legend>
      <div className="flex max-h-40 flex-col gap-1 overflow-auto">
        {options.map(({ id, name }) => (
          <label key={id} className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={selected.includes(id)}
              disabled={!selected.includes(id) && selected.length >= limit}
              onChange={(event) =>
                onChange(
                  event.currentTarget.checked
                    ? [...selected, id]
                    : selected.filter((value) => value !== id),
                )
              }
            />
            {name}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function assignedIds(
  detail: IssueDetail,
  candidates: IssueCandidates,
): ReadonlyArray<string> | null {
  const ids: string[] = [];
  for (const assignee of detail.assignees) {
    const matches = candidates.assignees.filter((candidate) => candidate.login === assignee.login);
    if (matches.length !== 1 || matches[0] === undefined) return null;
    ids.push(matches[0].id);
  }
  return ids;
}

export function IssueEditing({
  detail,
  reference,
  environmentId,
  canWrite,
  disabled,
  mutate,
}: {
  readonly detail: IssueDetail;
  readonly reference: IssueRef;
  readonly environmentId: EnvironmentId;
  readonly canWrite: boolean;
  readonly disabled: boolean;
  readonly mutate: (
    send: () => Promise<AsyncResult.AsyncResult<unknown, unknown>>,
  ) => Promise<boolean>;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const update = useAtomCommand(issueEnvironment.update, { reportFailure: false });
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(detail.title);
  const [body, setBody] = useState(detail.body);
  const [labels, setLabels] = useState<ReadonlyArray<string> | undefined>();
  const [assignees, setAssignees] = useState<ReadonlyArray<string> | undefined>();
  const [baseline, setBaseline] = useState("");
  const writable = detail.writable && canWrite;
  const text = writable && detail.capabilities.edit && detail.viewerPermissions.edit;
  const labelable = writable && detail.capabilities.labels && detail.viewerPermissions.labels;
  const assignable =
    writable && detail.capabilities.assignees && detail.viewerPermissions.assignees;
  const { projectId, tracker, host, scope } = reference;
  const candidates = useEnvironmentQuery(
    editing && (labelable || assignable)
      ? issueEnvironment.candidates({
          environmentId,
          input: { projectId, tracker, ...(host === undefined ? {} : { host }), scope },
        })
      : null,
    resolve,
  );

  if (!text && !labelable && !assignable) return null;

  const current = JSON.stringify([detail.title, detail.body, detail.labels, detail.assignees]);
  const open = () => {
    setBaseline(current);
    setTitle(detail.title);
    setBody(detail.body);
    setLabels(undefined);
    setAssignees(undefined);
    setEditing(true);
  };
  if (!editing)
    return (
      <Button size="xs" variant="outline" disabled={disabled} onClick={open}>
        <T>Edit issue</T>
      </Button>
    );

  const data = candidates.isSuccess ? candidates.data : null;
  const currentLabels = detail.labels.map((label) => label.name);
  const currentAssignees = data && assignedIds(detail, data);
  const changes: IssueUpdateInput = {
    ...reference,
    ...(text && title.trim() !== detail.title ? { title: title.trim() } : {}),
    ...(text && body !== detail.body ? { body } : {}),
    ...(labelable && data && labels !== undefined ? { labels } : {}),
    ...(assignable && currentAssignees && assignees !== undefined ? { assignees } : {}),
  };
  const stale = baseline !== current;
  const invalid =
    disabled ||
    stale ||
    (text && !title.trim()) ||
    ((labels !== undefined || assignees !== undefined) && candidates.isPending) ||
    (changes.title === undefined &&
      changes.body === undefined &&
      changes.labels === undefined &&
      changes.assignees === undefined);

  return (
    <form
      data-slot="issue-comment-composer"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!invalid && (await mutate(() => update({ environmentId, input: changes }))))
          setEditing(false);
      }}
    >
      {stale && (
        <div role="alert">
          <T>The issue changed while you were editing.</T>
          <Button type="button" size="xs" variant="ghost" disabled={disabled} onClick={open}>
            <T>Reload fields</T>
          </Button>
        </div>
      )}
      {text && (
        <>
          <Input
            value={title}
            onValueChange={setTitle}
            aria-label={gt("Issue title")}
            maxLength={1024}
            disabled={disabled}
          />
          <textarea
            data-slot="issue-composer-textarea"
            aria-label={gt("Issue description")}
            value={body}
            rows={4}
            maxLength={65_536}
            onChange={(event) => setBody(event.currentTarget.value)}
            disabled={disabled}
          />
        </>
      )}
      <WorkbenchQueryFeedback query={candidates} />
      {data?.truncated && (
        <p role="status">
          <T>The tracker returned a partial candidate list.</T>
        </p>
      )}
      {labelable && data && (
        <FieldOptions
          label={gt("Labels")}
          options={[...new Set([...currentLabels, ...data.labels.map((label) => label.name)])].map(
            (name) => ({ id: name, name }),
          )}
          selected={labels ?? currentLabels}
          limit={50}
          disabled={disabled || candidates.isPending}
          onChange={setLabels}
        />
      )}
      {assignable &&
        data &&
        (currentAssignees === null ? (
          <p>
            <T>
              The tracker did not identify all current assignees. Assignment editing is unavailable.
            </T>
          </p>
        ) : (
          <FieldOptions
            label={gt("Assignees")}
            options={data.assignees.map((entry) => ({
              id: entry.id,
              name: entry.name ?? entry.login,
            }))}
            selected={assignees ?? currentAssignees}
            limit={25}
            disabled={disabled || candidates.isPending}
            onChange={setAssignees}
          />
        ))}
      <div data-slot="issue-create-actions">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={disabled}
          onClick={() => setEditing(false)}
        >
          <T>Cancel</T>
        </Button>
        <Button type="submit" size="xs" disabled={invalid}>
          <T>Save changes</T>
        </Button>
      </div>
    </form>
  );
}

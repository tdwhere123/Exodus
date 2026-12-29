import type { BotId } from "@exodus/contracts/protocol/identity";
import type { MatterChange } from "@exodus/contracts/work";
import { T, useGT } from "gt-react";
import { Button } from "~/ui/primitives/button";
import { Checkbox } from "~/ui/primitives/checkbox";
import type { OpenMatter } from "./matterQueries";

type Grant = NonNullable<OpenMatter["collaborations"]>[number];
type Field = Grant["readFields"][number];
export type CollaborationDraft = {
  version: number;
  collaborationId: string | undefined;
  read: readonly Field[];
  append: boolean;
  replace: boolean;
};
export type CollaborationAction =
  | Omit<
      Extract<MatterChange, { action: "collaborate" }>,
      "matterId" | "expectedVersion" | "requestId"
    >
  | { action: "revokeCollaboration"; botId: BotId };

export function MatterCollaboration({
  botId,
  grant,
  version,
  draft,
  onDraft,
  editable,
  busy,
  onChange,
}: {
  botId: BotId;
  grant: Grant | undefined;
  version: number;
  draft: CollaborationDraft | undefined;
  onDraft: (draft: CollaborationDraft) => void;
  editable: boolean;
  busy: boolean;
  onChange: (action: CollaborationAction) => void;
}) {
  const gt = useGT();
  const fields: [Field, string][] = [
    ["title", gt("Title")],
    ["goal", gt("Goal")],
    ["decisions", gt("Decisions")],
    ["progress", gt("Progress")],
    ["next", gt("Next step")],
    ["questions", gt("Open questions")],
  ];
  const current =
    draft?.version === version && draft.collaborationId === grant?.collaborationId
      ? draft
      : undefined;
  const { read, append, replace } = current ?? {
    read: grant?.readFields ?? [],
    append: grant?.appendProgress ?? false,
    replace: grant?.replaceNext ?? false,
  };
  const update = (patch: Partial<Pick<CollaborationDraft, "read" | "append" | "replace">>) =>
    onDraft({
      version,
      collaborationId: grant?.collaborationId,
      read,
      append,
      replace,
      ...patch,
    });
  const unchanged =
    grant &&
    read.length === grant.readFields.length &&
    read.every((field) => grant.readFields.includes(field)) &&
    append === grant.appendProgress &&
    replace === grant.replaceNext;
  return (
    <details open={!!grant || !!current}>
      <summary>{grant ? gt("Ongoing collaboration enabled") : gt("Ongoing collaboration")}</summary>
      <small>
        <T>
          This Bot can read future changes to selected fields. This does not start work or change
          one-time sharing.
        </T>
      </small>
      <fieldset data-slot="matter-permissions">
        <legend>{gt("Read access")}</legend>
        {fields.map(([field, label]) => (
          <label key={field}>
            <Checkbox
              checked={read.includes(field)}
              disabled={busy || !editable}
              onCheckedChange={(checked) => {
                update({
                  read: checked ? [...read, field] : read.filter((key) => key !== field),
                  append: append && (checked || field !== "progress"),
                  replace: replace && (checked || field !== "next"),
                });
              }}
            />
            {label}
          </label>
        ))}
      </fieldset>
      <fieldset data-slot="matter-permissions">
        <legend>{gt("Allow direct changes")}</legend>
        <label>
          <Checkbox
            checked={append}
            disabled={busy || !editable || !read.includes("progress")}
            onCheckedChange={(append) => update({ append })}
          />
          {gt("Append to progress")}
        </label>
        <label>
          <Checkbox
            checked={replace}
            disabled={busy || !editable || !read.includes("next")}
            onCheckedChange={(replace) => update({ replace })}
          />
          {gt("Replace next step")}
        </label>
      </fieldset>
      {editable && (
        <Button
          size="compact"
          disabled={busy || !read.length || unchanged}
          onClick={() =>
            onChange({
              action: "collaborate",
              botId,
              readFields: read,
              appendProgress: append,
              replaceNext: replace,
            })
          }
        >
          {grant ? gt("Update permissions") : gt("Allow collaboration")}
        </Button>
      )}
      {grant && (
        <Button
          size="compact"
          variant="ghost-muted"
          disabled={busy}
          onClick={() => onChange({ action: "revokeCollaboration", botId })}
        >
          <T>Stop collaboration</T>
        </Button>
      )}
    </details>
  );
}

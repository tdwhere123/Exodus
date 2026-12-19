import { AsyncResult } from "effect/reactivity";
import {
  canEditPullRequestChangeRequest,
  canEditPullRequestMaintainerEdits,
} from "@exodus/client-runtime/workspace/source-control/pull-request/editing";
import type { PullRequestAction, PullRequestActionInput } from "@exodus/contracts/workspace";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { ensureLocalApi } from "~/host/localApi";
import { pullRequestEnvironment as pr } from "~/environments/workspace/pullRequests";
import { useAtomCommand } from "~/rpc/atomHooks";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import {
  availablePullRequestActions,
  pullRequestMergeMethods,
  type PullRequestWorkbenchContext,
} from "./pullRequestWorkbenchModel";

function PullRequestEdit({ context }: { readonly context: PullRequestWorkbenchContext }) {
  const gt = useGT();
  const { target, detail, disabled, mutate } = context;
  const update = useAtomCommand(pr.update, { reportFailure: false });
  const [baseline, setBaseline] = useState<string | null>(null);
  const [title, setTitle] = useState(detail.title);
  const [body, setBody] = useState(detail.body);
  const [maintainer, setMaintainer] = useState(detail.maintainerCanModify ?? false);
  const canEdit = canEditPullRequestChangeRequest(detail);
  const canEditMaintainer = canEditPullRequestMaintainerEdits(detail);
  const current = JSON.stringify([detail.title, detail.body, detail.maintainerCanModify]);
  const stale = baseline !== current;
  const beginEdit = () => {
    setTitle(detail.title);
    setBody(detail.body);
    setMaintainer(detail.maintainerCanModify ?? false);
    setBaseline(current);
  };
  if (!canEdit && !canEditMaintainer) return null;
  if (baseline === null) {
    return (
      <Button size="xs" variant="outline" disabled={disabled} onClick={beginEdit}>
        <T>Edit pull request</T>
      </Button>
    );
  }

  const changes = {
    ...(canEdit && title.trim() !== detail.title ? { title: title.trim() } : {}),
    ...(canEdit && body !== detail.body ? { body } : {}),
    ...(canEditMaintainer && maintainer !== detail.maintainerCanModify
      ? { maintainerCanModify: maintainer }
      : {}),
  };

  return (
    <form
      data-slot="issue-comment-composer"
      onSubmit={async (event) => {
        event.preventDefault();
        if (disabled || stale || (canEdit && !title.trim()) || Object.keys(changes).length === 0)
          return;
        if (await mutate(() => update({ ...target, input: { ...target.input, ...changes } })))
          setBaseline(null);
      }}
    >
      {stale && (
        <div role="alert">
          <T>The pull request changed while you were editing.</T>
          <Button type="button" size="xs" variant="ghost" disabled={disabled} onClick={beginEdit}>
            <T>Reload fields</T>
          </Button>
        </div>
      )}
      {canEdit && (
        <>
          <Input
            value={title}
            onValueChange={setTitle}
            maxLength={1024}
            aria-label={gt("Pull request title")}
            disabled={disabled}
          />
          <textarea
            data-slot="issue-composer-textarea"
            rows={4}
            value={body}
            maxLength={65_536}
            aria-label={gt("Pull request description")}
            onChange={(event) => setBody(event.currentTarget.value)}
            disabled={disabled}
          />
        </>
      )}
      {canEditMaintainer && (
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={maintainer}
            onChange={(event) => setMaintainer(event.currentTarget.checked)}
            disabled={disabled}
          />
          <T>Allow maintainers to edit the source branch</T>
        </label>
      )}
      <div data-slot="issue-create-actions">
        <Button
          size="xs"
          variant="ghost"
          type="button"
          onClick={() => setBaseline(null)}
          disabled={disabled}
        >
          <T>Cancel</T>
        </Button>
        <Button
          size="xs"
          type="submit"
          disabled={
            disabled || stale || (canEdit && !title.trim()) || Object.keys(changes).length === 0
          }
        >
          <T>Save changes</T>
        </Button>
      </div>
    </form>
  );
}

export function PullRequestActions({ context }: { readonly context: PullRequestWorkbenchContext }) {
  const gt = useGT();
  const run = useAtomCommand(pr.runAction, { reportFailure: false });
  const { target, detail, canWrite, disabled, mutate } = context;
  if (!canWrite) return null;

  const labels: Record<PullRequestAction, string> = {
    close: gt("Close pull request"),
    reopen: gt("Reopen pull request"),
    ready: gt("Mark ready for review"),
    draft: gt("Return to draft"),
    merge: gt("Merge pull request"),
    "delete-branch": gt("Delete source branch"),
    "update-branch": gt("Update source branch"),
    "enable-auto-merge": gt("Enable auto-merge"),
    "disable-auto-merge": gt("Disable auto-merge"),
    revert: gt("Open revert pull request"),
    "approve-workflows": gt("Approve workflows from this pull request"),
  };
  const actions = availablePullRequestActions(detail);
  const mergeMethods = pullRequestMergeMethods(detail);
  const updateMethods = (detail.viewerPermissions.updateMethods ?? []).filter((method) =>
    detail.capabilities.updateMethods?.includes(method),
  );
  const choices = actions.flatMap<
    Pick<PullRequestActionInput, "action" | "mergeMethod" | "updateMethod"> & {
      readonly method: string | undefined;
    }
  >((action) => {
    if (action === "merge" || action === "enable-auto-merge") {
      return mergeMethods.map((mergeMethod) => ({ action, mergeMethod, method: mergeMethod }));
    }
    if (action === "update-branch") {
      return updateMethods.map((updateMethod) => ({ action, updateMethod, method: updateMethod }));
    }
    return [{ action, method: undefined }];
  });

  return (
    <div className="flex flex-col gap-2">
      <PullRequestEdit context={context} />
      {choices.length === 0 && (
        <p>
          <T>No pull request actions are available for this forge, account, and state.</T>
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {choices.map(({ method, ...input }) => {
          const name =
            method === undefined
              ? labels[input.action]
              : gt("{action} ({method})", { action: labels[input.action], method });
          return (
            <Button
              key={`${input.action}:${method ?? ""}`}
              size="xs"
              variant="outline"
              disabled={disabled}
              onClick={() => {
                void mutate(async () => {
                  const confirmed = await ensureLocalApi().dialogs.confirm(
                    gt("{action} for pull request #{number} in {repository}?", {
                      action: name,
                      number: detail.number,
                      repository: detail.repository,
                    }),
                    { variant: "destructive" },
                  );
                  if (!confirmed) return AsyncResult.initial(false);
                  return run({
                    ...target,
                    input: {
                      ...target.input,
                      ...input,
                      ...(detail.headSha === undefined ? {} : { expectedHeadSha: detail.headSha }),
                    },
                  });
                });
              }}
            >
              {name}
            </Button>
          );
        })}
      </div>
    </div>
  );
}

import type { PullRequestDiffFileContentsResult } from "@exodus/contracts/workspace";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { withUiCleanup } from "~/ui/withUiCleanup";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/rpc/environmentQuery";
import { pullRequestEnvironment as pr } from "~/environments/workspace/sourceControl";
import { useAtomCommand } from "~/rpc/atomHooks";
import { Button } from "~/ui/primitives/button";
import type { PullRequestWorkbenchChangedFile } from "../pullRequestModel";
import { WorkbenchQueryFeedback } from "../WorkbenchControls";
import type { PullRequestWorkbenchContext } from "./pullRequestWorkbenchModel";

function FileContents({
  context,
  file,
}: {
  readonly context: PullRequestWorkbenchContext;
  readonly file: PullRequestWorkbenchChangedFile;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const read = useAtomCommand(pr.diffFileContents, { reportFailure: false });
  const [contents, setContents] = useState<PullRequestDiffFileContentsResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const { target, detail } = context;
  const changeType =
    file.status === "added"
      ? "new"
      : file.status === "deleted"
        ? "deleted"
        : file.status === "renamed"
          ? file.additions + file.deletions === 0
            ? "rename-pure"
            : "rename-changed"
          : "change";

  return (
    <div className="flex flex-col gap-2">
      <Button
        size="xs"
        variant="outline"
        disabled={loading || detail.headSha === undefined}
        onClick={async () => {
          setLoading(true);
          setError(null);
          setContents(null);
          return withUiCleanup(
            async () => {
              const result = await read({
                ...target,
                input: {
                  ...target.input,
                  changeType,
                  oldPath: file.oldPath ?? file.path,
                  newPath: file.path,
                },
              });
              if (AsyncResult.isSuccess(result)) setContents(result.value);
              if (result._tag === "Failure")
                setError(formatEnvironmentQueryError(result.cause, resolve));
            },
            () => {
              setLoading(false);
            },
          );
        }}
      >
        {loading ? <T>Loading…</T> : <T>Load file contents</T>}
      </Button>
      {detail.headSha === undefined && (
        <p>
          <T>The forge did not report a head revision.</T>
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {contents && (
        <div className="flex flex-col gap-2">
          {changeType !== "new" && (
            <details>
              <summary>{gt("Original file")}</summary>
              <pre className="overflow-auto text-xs">{contents.oldContents}</pre>
            </details>
          )}
          {changeType !== "deleted" && (
            <details>
              <summary>{gt("New file")}</summary>
              <pre className="overflow-auto text-xs">{contents.newContents}</pre>
            </details>
          )}
        </div>
      )}
    </div>
  );
}

export function PullRequestFiles({
  context,
  files,
}: {
  readonly context: PullRequestWorkbenchContext;
  readonly files: ReadonlyArray<PullRequestWorkbenchChangedFile>;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const setViewed = useAtomCommand(pr.setFilesViewed, { reportFailure: false });
  const { target, detail, canWrite, disabled, mutate } = context;
  const supportsViewed = detail.capabilities.viewedFiles !== undefined;
  const viewed = useEnvironmentQuery(supportsViewed ? pr.filesViewed(target) : null, resolve);
  const [selectedPath, setSelectedPath] = useState("");
  const selected = files.find((file) => file.path === selectedPath);
  const state = viewed.data?.files.find((file) => file.path === selectedPath)?.state;

  return (
    <div className="flex flex-col gap-2">
      {!detail.capabilities.diff && (
        <p>
          <T>This forge does not provide file diffs.</T>
        </p>
      )}
      {!supportsViewed && (
        <p>
          <T>This forge does not support viewed-file tracking.</T>
        </p>
      )}
      {supportsViewed && <WorkbenchQueryFeedback query={viewed} />}
      {viewed.data?.truncated && (
        <p role="status">
          <T>The forge returned partial viewed-file status.</T>
        </p>
      )}
      {files.length > 0 && (
        <label className="flex flex-wrap items-center gap-2">
          <T>Changed file</T>
          <select
            data-slot="issue-create-scope-select"
            value={selectedPath}
            onChange={(event) => setSelectedPath(event.currentTarget.value)}
          >
            <option value="">{gt("Select a file")}</option>
            {files.map((file) => (
              <option key={file.path} value={file.path}>
                {file.path}
              </option>
            ))}
          </select>
        </label>
      )}
      {selected && detail.capabilities.diff && detail.provider !== "bitbucket" && (
        <FileContents key={selected.path} file={selected} context={context} />
      )}
      {detail.provider === "bitbucket" && (
        <p>
          <T>This forge does not provide full file contents.</T>
        </p>
      )}
      {selected &&
        supportsViewed &&
        viewed.isSuccess &&
        (state !== undefined || !viewed.data?.truncated) && (
          <div className="flex flex-wrap items-center gap-2">
            <span>
              {state === "viewed"
                ? gt("Viewed")
                : state === "dismissed"
                  ? gt("Changed since viewed")
                  : gt("Unviewed")}
            </span>
            {canWrite && detail.headSha !== undefined && (
              <Button
                size="xs"
                variant="outline"
                disabled={disabled || viewed.isPending}
                onClick={() =>
                  void mutate(async () => {
                    return withUiCleanup(
                      async () => {
                        return await setViewed({
                          ...target,
                          input: {
                            ...target.input,
                            files: [
                              {
                                path: selected.path,
                                viewed: state !== "viewed",
                                ...(detail.capabilities.viewedFiles === "environment" &&
                                selected.revision !== undefined
                                  ? { revision: selected.revision }
                                  : {}),
                              },
                            ],
                          },
                        });
                      },
                      () => {
                        viewed.refresh();
                      },
                    );
                  })
                }
              >
                {state === "viewed" ? <T>Mark unviewed</T> : <T>Mark viewed</T>}
              </Button>
            )}
          </div>
        )}
    </div>
  );
}

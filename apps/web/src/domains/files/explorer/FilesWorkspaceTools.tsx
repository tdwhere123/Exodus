import type { EnvironmentId, ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { filesystemEnvironment } from "~/environments/workspace/filesystem";
import { projectEnvironment } from "~/environments/workspace/projects";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import { useAtomCommand } from "~/rpc/atomHooks";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";

const CONTENT_SEARCH_LIMIT = 50;

function absolutePath(cwd: string, relative: string): string {
  if (relative.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(relative)) return relative;
  const base = cwd.endsWith("/") ? cwd.slice(0, -1) : cwd;
  return `${base}/${relative.replace(/^\/+/u, "")}`;
}

export function FilesWorkspaceTools({
  environmentId,
  projectId,
  cwd,
  selectedPath,
  threadId,
  onSelectFile,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly cwd: string;
  readonly selectedPath: string;
  readonly threadId: ThreadId | null;
  readonly onSelectFile: (path: string) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [contentQuery, setContentQuery] = useState("");
  const [showIgnored, setShowIgnored] = useState(false);
  const [repositoryPath, setRepositoryPath] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const searchable = contentQuery.trim().length > 0;
  const selectedAbsolute =
    selectedPath.length > 0 && cwd.length > 0 ? absolutePath(cwd, selectedPath) : null;

  const search = useEnvironmentQuery(
    searchable
      ? projectEnvironment.searchContents({
          environmentId,
          input: {
            cwd,
            query: contentQuery,
            limit: CONTENT_SEARCH_LIMIT,
            caseSensitive: false,
            wholeWord: false,
            useRegex: false,
          },
        })
      : null,
    resolve,
  );
  const ignored = useEnvironmentQuery(
    showIgnored ? projectEnvironment.listIgnoredFiles({ environmentId, input: { cwd } }) : null,
    resolve,
  );
  const folders = useEnvironmentQuery(
    filesystemEnvironment.listFolders({ environmentId, input: { projectId } }),
    resolve,
  );
  const scan = useEnvironmentQuery(
    cwd.length > 0
      ? filesystemEnvironment.scanFolders({ environmentId, input: { workspaceRoot: cwd } })
      : null,
    resolve,
  );
  const metadata = useEnvironmentQuery(
    selectedAbsolute !== null
      ? filesystemEnvironment.getMetadata({
          environmentId,
          input: { paths: [selectedAbsolute] },
        })
      : null,
    resolve,
  );
  const addRepository = useAtomCommand(filesystemEnvironment.addTaskFolderRepository, {
    reportFailure: false,
  });
  const metadataEntry = metadata.data?.entries[0] ?? null;

  return (
    <div data-slot="file-workspace-tools" className="flex flex-col gap-2 border-t px-2 py-2">
      <Input
        size="compact"
        value={contentQuery}
        onChange={(event) => setContentQuery(event.currentTarget.value)}
        placeholder={gt("Search file contents")}
        aria-label={gt("Search file contents")}
      />
      {search.error ? <p role="alert">{search.error}</p> : null}
      {search.data?.regexFallbackError ? (
        <p role="status">{search.data.regexFallbackError}</p>
      ) : null}
      {search.data && search.data.matches.length > 0 ? (
        <ul className="flex max-h-40 flex-col gap-1 overflow-auto text-xs">
          {search.data.matches.map((match) => (
            <li key={`${match.path}:${match.lineNumber}:${match.lineContent}`}>
              <button
                type="button"
                className="w-full truncate text-start"
                onClick={() => onSelectFile(match.path)}
              >
                {match.path}:{match.lineNumber} {match.lineContent}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {search.data?.truncated ? (
        <p role="status">
          <T>Results are truncated.</T>
        </p>
      ) : null}
      {metadataEntry ? (
        <p data-slot="file-metadata" className="text-xs text-(color:--ex-text-muted)">
          {metadataEntry.kind === "file" ? gt("File") : metadataEntry.kind}
          {metadataEntry.kind === "file" ? (
            <>
              {" · "}
              <span>
                <T context="column header, file size">Size</T>:{" "}
                {metadataEntry.byteLength === undefined
                  ? gt("Unknown")
                  : gt("{count, plural, one {{count} byte} other {{count} bytes}}", {
                      count: metadataEntry.byteLength,
                    })}
              </span>
            </>
          ) : null}
          {metadataEntry.mimeType ? ` · ${metadataEntry.mimeType}` : ""}
        </p>
      ) : null}
      <Button
        type="button"
        size="xs"
        variant="ghost"
        aria-pressed={showIgnored}
        onClick={() => setShowIgnored((current) => !current)}
      >
        <T>Ignored files</T>
      </Button>
      {ignored.error ? <p role="alert">{ignored.error}</p> : null}
      {ignored.data && ignored.data.files.length > 0 ? (
        <ul className="flex max-h-32 flex-col gap-1 overflow-auto text-xs">
          {ignored.data.files.map((file) => (
            <li key={file.path}>
              <button
                type="button"
                className="w-full truncate text-start"
                onClick={() => onSelectFile(file.path)}
              >
                {file.path}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div data-slot="workspace-folders">
        <p className="text-xs font-medium">
          <T>Task folders</T>
        </p>
        {folders.error ? <p role="alert">{folders.error}</p> : null}
        <ul className="flex max-h-32 flex-col gap-1 overflow-auto text-xs">
          {(folders.data?.folders ?? []).map((folder) => (
            <li key={folder.path} className="truncate">
              {folder.name} · {folder.state}
            </li>
          ))}
        </ul>
        {scan.data && scan.data.folders.length > 0 ? (
          <ul className="flex max-h-32 flex-col gap-1 overflow-auto text-xs">
            {scan.data.folders.map((folder) => (
              <li key={`${folder.source}:${folder.path}`} className="truncate">
                {folder.name}
                {folder.isGitRepository ? gt(" · git") : ""}
              </li>
            ))}
          </ul>
        ) : null}
        {threadId ? (
          <form
            className="mt-1 flex gap-1"
            onSubmit={(event) => {
              event.preventDefault();
              const repository = repositoryPath.trim();
              if (repository.length === 0) return;
              setActionError(null);
              void addRepository({
                environmentId,
                input: { threadId, repositoryPath: repository },
              }).then((result) => {
                if (result._tag === "Failure") {
                  setActionError(gt("Could not add the repository to the task folder."));
                  return;
                }
                setRepositoryPath("");
                folders.refresh();
              });
            }}
          >
            <Input
              size="compact"
              value={repositoryPath}
              onChange={(event) => setRepositoryPath(event.currentTarget.value)}
              placeholder={gt("Repository path")}
              aria-label={gt("Repository path")}
            />
            <Button type="submit" size="xs" variant="secondary">
              <T>Add</T>
            </Button>
          </form>
        ) : null}
        {actionError ? <p role="alert">{actionError}</p> : null}
      </div>
    </div>
  );
}

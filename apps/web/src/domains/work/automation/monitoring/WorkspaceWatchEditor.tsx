import type {
  ObservationSubscription,
  WorkspaceFileWatchPreviewResponse,
} from "@exodus/contracts/observation";
import type { WorkspaceFolder } from "@exodus/contracts/workspace";
import { T, msg, useMessages } from "gt-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";

import { useStableCallback } from "~/ui/hooks/useStableCallback";
import { Button } from "~/ui/primitives/button";
import {
  compileLocalWatchDraft,
  confirmLocalWatchSave,
  makeLocalWatchSave,
  PREVIEW_LABELS,
  safeRelativeSample,
  selectableWatchFolders,
  workspaceWatchDraft,
  type LocalWatchDraft,
  type ManagedWatchProject,
  type WorkspaceWatchPorts,
} from "./workspaceWatchModel";

export function WorkspaceWatchEditor({
  projects,
  ports,
  subscription,
  onSave,
  onCancel,
}: {
  readonly projects: readonly ManagedWatchProject[];
  readonly ports: WorkspaceWatchPorts;
  readonly subscription: ObservationSubscription | null;
  readonly onSave: (subscription: ObservationSubscription) => void;
  readonly onCancel: () => void;
}) {
  const t = useMessages();
  const id = useId();
  const [draft, setDraft] = useState(() => workspaceWatchDraft(subscription));
  const [folderRead, setFolderRead] = useState<{
    readonly project: string;
    readonly folders: readonly WorkspaceFolder[];
    readonly failed?: true;
  } | null>(null);
  const [sample, setSample] = useState("");
  const [preview, setPreview] = useState<
    WorkspaceFileWatchPreviewResponse["verdict"] | "pending" | "unavailable" | null
  >(null);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const writing = useRef(false);
  const previewRequest = useRef<AbortController | null>(null);
  const listFolders = useStableCallback(ports.listFolders);
  const project = projects.find(({ id }) => id === draft.project) ?? null;
  const projectId = project?.id ?? null;
  const currentFolders = folderRead?.project === projectId ? folderRead : null;
  const folders = currentFolders?.folders ?? [];
  const knownFolder =
    draft.directory === "" || folders.some(({ path }) => path === draft.directory);
  const compiled = compileLocalWatchDraft(draft, projects, folders);
  const ready = compiled?.ok === true ? compiled : null;
  const relativePath = safeRelativeSample(sample);
  const editing = subscription !== null;
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- focus a usable control after the user explicitly opens this editor
  useLayoutEffect(() => {
    document.getElementById(`${id}-${editing ? "include" : "project"}`)?.focus();
  }, [editing, id]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- only read folders registered to the chosen Host project
  useEffect(() => {
    if (projectId === null) return;
    const abort = new AbortController();
    void listFolders(projectId, abort.signal).then(
      (entries) => {
        if (!abort.signal.aborted)
          setFolderRead({ project: projectId, folders: selectableWatchFolders(entries) });
      },
      () => {
        if (!abort.signal.aborted) setFolderRead({ project: projectId, folders: [], failed: true });
      },
    );
    return () => abort.abort();
  }, [listFolders, projectId]);

  const cancelPreview = () => {
    previewRequest.current?.abort();
    previewRequest.current = null;
    setPreview(null);
  };
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- cancel the only in-flight read-only sample check when the editor closes
  useEffect(() => () => previewRequest.current?.abort(), []);

  function changeDraft(patch: Partial<LocalWatchDraft>) {
    cancelPreview();
    setSaveError(null);
    setDraft((previous) => ({ ...previous, ...patch }));
  }

  async function checkSample() {
    if (!ready || !relativePath) return;
    cancelPreview();
    const abort = new AbortController();
    previewRequest.current = abort;
    setPreview("pending");
    const result = await ports
      .preview({ config: ready.config, relativePath }, abort.signal)
      .catch(() => null);
    if (!abort.signal.aborted) setPreview(result?.verdict ?? "unavailable");
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!ready || writing.current) return;
    const command = makeLocalWatchSave(ready, subscription);
    if (!command) return;
    writing.current = true;
    setBusy(true);
    setSaveError(null);
    const result = await confirmLocalWatchSave(ports, command);
    writing.current = false;
    setBusy(false);
    if ("subscription" in result) onSave(result.subscription);
    else
      setSaveError(
        "error" in result
          ? result.error
          : t(msg("The Host did not confirm the save. Check subscriptions before retrying.")),
      );
  }

  return (
    <form data-slot="local-watch-editor" onSubmit={(event) => void save(event)}>
      <h3>{subscription ? <T>Edit workspace listener</T> : <T>New workspace listener</T>}</h3>
      <div data-slot="local-watch-editor-grid">
        <label htmlFor={id + "-project"}>
          <T>Registered project</T>
          <select
            id={id + "-project"}
            value={draft.project}
            disabled={busy || subscription !== null}
            onChange={(event) => {
              setFolderRead(null);
              changeDraft({ project: event.currentTarget.value, directory: "" });
            }}
          >
            <option value="">{t(msg("Choose a project"))}</option>
            {projects.map(({ id, title }) => (
              <option key={id} value={id}>
                {title}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor={id + "-directory"}>
          <T>Managed directory</T>
          <select
            id={id + "-directory"}
            value={draft.directory}
            disabled={busy || project === null || currentFolders === null}
            onChange={(event) => changeDraft({ directory: event.currentTarget.value })}
          >
            <option value="">{t(msg("Project root"))}</option>
            {!knownFolder && (
              <option value={draft.directory} disabled>
                {t(msg("Previously saved directory"))}
              </option>
            )}
            {folders.map(({ name, path }) => (
              <option key={path} value={path}>
                {name}
              </option>
            ))}
          </select>
        </label>
        {project && currentFolders?.failed && (
          <small>
            <T>Managed folders could not be listed. The project root is still selectable.</T>
          </small>
        )}
        {project && currentFolders && !knownFolder && (
          <small role="alert">
            <T>
              Choose a managed directory before saving. The previous directory is not available.
            </T>
          </small>
        )}
        <label htmlFor={id + "-include"}>
          <T>Include globs</T>
          <input
            id={id + "-include"}
            placeholder="src/**, docs/**"
            value={draft.includeGlobs}
            disabled={busy}
            maxLength={4096}
            onChange={(event) => changeDraft({ includeGlobs: event.currentTarget.value })}
          />
        </label>
        <label htmlFor={id + "-exclude"}>
          <T>Exclude globs</T>
          <input
            id={id + "-exclude"}
            placeholder="dist/**"
            value={draft.excludeGlobs}
            disabled={busy}
            maxLength={4096}
            onChange={(event) => changeDraft({ excludeGlobs: event.currentTarget.value })}
          />
        </label>
      </div>
      <label data-slot="local-watch-check">
        <input
          type="checkbox"
          checked={draft.respectGitignore}
          disabled={busy}
          onChange={(event) => changeDraft({ respectGitignore: event.currentTarget.checked })}
        />
        <T>Respect .gitignore</T>
      </label>
      <div data-slot="local-watch-preview">
        <div>
          <strong>
            <T>Verify without listening</T>
          </strong>
          <p>
            <T>
              Check one relative path against your filters. This does not read file contents, start
              a listener, or create an event.
            </T>
          </p>
        </div>
        <div data-slot="local-watch-preview-control">
          <label htmlFor={id + "-sample"}>
            <T>Sample file path</T>
            <input
              id={id + "-sample"}
              placeholder="src/example.ts"
              value={sample}
              maxLength={1024}
              onChange={(event) => {
                cancelPreview();
                setSample(event.currentTarget.value);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                if (!busy && preview !== "pending") void checkSample();
              }}
            />
          </label>
          <Button
            type="button"
            size="xs"
            variant="secondary"
            disabled={!ready || !relativePath || busy || preview === "pending"}
            onClick={() => void checkSample()}
          >
            <T>Verify path</T>
          </Button>
        </div>
        {sample.trim() && !relativePath && (
          <p>
            <T>Use a relative file path inside the selected directory.</T>
          </p>
        )}
        {preview && (
          <p role="status">
            {preview === "pending" ? (
              <T>Verifying on this Host…</T>
            ) : preview === "unavailable" ? (
              <T>Verification is unavailable on this connection.</T>
            ) : (
              t(PREVIEW_LABELS[preview])
            )}
          </p>
        )}
      </div>
      {compiled?.ok === false && <p role="alert">{compiled.message}</p>}
      {saveError && <p role="alert">{saveError}</p>}
      <div data-slot="local-watch-actions">
        <Button type="button" size="xs" variant="ghost-muted" disabled={busy} onClick={onCancel}>
          <T>Cancel</T>
        </Button>
        <Button type="submit" size="xs" disabled={!ready || busy}>
          {busy ? <T>Saving configuration…</T> : <T>Save listener configuration</T>}
        </Button>
      </div>
    </form>
  );
}

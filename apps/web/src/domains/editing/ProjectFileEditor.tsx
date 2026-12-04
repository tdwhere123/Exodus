import { T, useGT } from "gt-react";
import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";

import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import { ActiveWriterVeil } from "~/domains/files/writer-status/ActiveWriterVeil";
import {
  DraftProposalReviewBar,
  FileWriterBanner,
} from "~/domains/files/writer-status/FileWriterBanner";
import { DiffSurface } from "~/domains/git/diff-surface/DiffSurface";
import { ChatCircle, FileText } from "~/ui/icons";
import { DocumentBreadcrumb } from "~/ui/navigation/DocumentBreadcrumb";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { useSurfaceTheme } from "~/ui/useSurfaceTheme";

import {
  buildUnifiedConflictPatch,
  changeFileDraft,
  createFileEditorState,
  discardFileDraft,
  loadFileEditor,
  overwriteSave,
  reloadLatest,
  resolveEffectiveReadOnly,
  saveWithConflictCheck,
  toggleCompareDiff,
} from "./editingController";
import {
  getProjectFileLanguage,
  isEditableProjectFile,
  type FileEditorState,
  type FileSaveConflict,
  type ProjectFileEditorIo,
  type ProjectFileEditorProps,
} from "./editingTypes";
import { createProjectFileEditorIo } from "./projectFileEditorIo";
import "./editing.css";

export function ProjectFileEditor(props: ProjectFileEditorProps) {
  const { cwd, environmentId, projectId, relativePath } = props;
  const editable = projectId !== null && cwd.trim() !== "" && isEditableProjectFile(relativePath);
  return (
    <EditorSession
      key={JSON.stringify([environmentId, projectId, cwd, relativePath])}
      {...props}
      editable={editable}
    />
  );
}

function startEditorRead(
  cwd: string,
  relativePath: string,
  readFile: ProjectFileEditorIo["readFile"],
  onLoaded: (state: FileEditorState) => void,
) {
  const request = new AbortController();
  void loadFileEditor({ cwd, relativePath }, readFile, request.signal).then((loaded) => {
    if (!request.signal.aborted) onLoaded(loaded);
  });
  return request;
}

function useEditorSession({
  editable,
  cwd,
  relativePath,
  environmentId,
  io: injectedIo,
  activeWriter = null,
  activeWriterId,
}: ProjectFileEditorProps & { readonly editable: boolean }) {
  const [defaultIo] = useState(() => createProjectFileEditorIo(environmentId));
  const { readFile, writeFile } = injectedIo ?? defaultIo;
  const [document, setDocument] = useState(() => createFileEditorState(editable));
  const writerIdentity = activeWriter === null ? null : (activeWriterId ?? activeWriter);
  const [consent, setConsent] = useState({ writerIdentity, unlocked: false });
  const editingUnlocked = consent.writerIdentity === writerIdentity && consent.unlocked;
  if (consent.writerIdentity !== writerIdentity) setConsent({ writerIdentity, unlocked: false });

  const pendingLoad = useRef<AbortController | null>(null);
  const pendingSave = useRef<AbortController | null>(null);
  const writerLocked = activeWriter !== null && !editingUnlocked;
  const latestWriterLock = useRef(writerLocked);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- an in-flight disk read must check the committed writer gate before dispatching the write RPC.
  useLayoutEffect(() => {
    latestWriterLock.current = writerLocked;
  }, [writerLocked]);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- cancel the preflight RPC when its editor session unmounts.
  useLayoutEffect(() => () => pendingSave.current?.abort(), []);

  const readOnMount = useEffectEvent(() => {
    pendingLoad.current = startEditorRead(cwd, relativePath, readFile, setDocument);
  });
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- the initial read belongs to the keyed file session and is canceled when it unmounts.
  useEffect(() => {
    if (!editable) return;
    readOnMount();
    return () => pendingLoad.current?.abort();
  }, [editable]);

  const state: FileEditorState = { ...document, activeWriter, editingUnlocked };

  async function save(forceOverwrite = false) {
    if (pendingSave.current || resolveEffectiveReadOnly(state)) return;
    if (forceOverwrite ? state.conflict === null : state.conflict !== null || !state.isDirty)
      return;
    const request = new AbortController();
    pendingSave.current = request;
    setDocument({ ...document, phase: "saving" });
    const saveFile = forceOverwrite ? overwriteSave : saveWithConflictCheck;
    const result = await saveFile(
      state,
      { cwd, relativePath },
      { readFile, writeFile },
      {
        signal: request.signal,
        canWrite: () => !latestWriterLock.current,
      },
    );
    pendingSave.current = null;
    if (!request.signal.aborted) setDocument(result);
  }

  return {
    state,
    writerLocked,
    save,
    retry() {
      pendingLoad.current?.abort();
      setDocument(createFileEditorState(editable));
      pendingLoad.current = startEditorRead(cwd, relativePath, readFile, setDocument);
    },
    unlock() {
      setConsent({ writerIdentity, unlocked: true });
    },
    relock() {
      setConsent({ writerIdentity, unlocked: false });
    },
    changeDraft(contents: string) {
      setDocument(changeFileDraft(state, contents));
    },
    discard() {
      setDocument(discardFileDraft(state));
    },
    compare() {
      setDocument(toggleCompareDiff(state));
    },
    reload() {
      setDocument(reloadLatest(state));
    },
  };
}

function EditorSession(props: ProjectFileEditorProps & { readonly editable: boolean }) {
  const gt = useGT();
  const {
    theme: { appearance: resolvedTheme },
    attachTheme,
  } = useSurfaceTheme();
  const { relativePath, projectId, embedded = false, onStopWriter, onReferenceInChat } = props;
  const editor = useEditorSession(props);
  const { state, writerLocked } = editor;
  const [markdownView, setMarkdownView] = useState<"source" | "split" | "preview">("source");
  const effectiveMarkdownView = embedded && markdownView === "preview" ? "source" : markdownView;
  const language = props.editable ? getProjectFileLanguage(relativePath) : null;
  const hasDocument = state.baselineVersionToken !== null;
  const saving = state.phase === "saving";
  const readOnly = resolveEffectiveReadOnly(state);
  const canSave = hasDocument && !readOnly && state.isDirty && state.conflict === null;
  const writer = state.activeWriter;
  const stop = writer && onStopWriter ? () => onStopWriter(writer) : undefined;
  const takeover = props.onTakeover;
  const reference =
    !embedded && projectId && onReferenceInChat && state.phase !== "unsupported" && hasDocument
      ? () =>
          onReferenceInChat({
            resource: { kind: "file", projectId, path: relativePath },
            label: relativePath,
            excerpt: "",
          })
      : undefined;

  function handleSaveShortcut(event: KeyboardEvent) {
    if (
      !(event.metaKey || event.ctrlKey) ||
      event.altKey ||
      event.shiftKey ||
      event.key.toLowerCase() !== "s"
    )
      return;
    event.preventDefault();
    if (canSave) void editor.save();
  }

  return (
    <section
      ref={attachTheme}
      aria-label={gt("Project file editor")}
      data-slot="project-file-editor"
      onKeyDown={handleSaveShortcut}
    >
      <header data-slot="project-file-editor-header" data-embedded={embedded ? "true" : undefined}>
        {!embedded && <DocumentBreadcrumb path={relativePath} icon={<FileText size={14} />} />}
        {language && (
          <Badge variant="secondary" size="sm">
            {language.label || gt("Text")}
          </Badge>
        )}
        {state.isDirty && (
          <span
            data-slot="project-file-editor-dirty"
            role="img"
            aria-label={gt("Unsaved changes")}
          />
        )}
        {embedded && hasDocument && language?.markdown && (
          <div
            data-slot="project-file-editor-view"
            role="group"
            aria-label={gt("Markdown edit layout")}
          >
            <Button
              variant="ghost"
              size="micro"
              aria-pressed={effectiveMarkdownView === "source"}
              onClick={() => setMarkdownView("source")}
            >
              <T>Source</T>
            </Button>
            <Button
              variant="ghost"
              size="micro"
              aria-pressed={effectiveMarkdownView === "split"}
              onClick={() => setMarkdownView("split")}
            >
              <T>Split</T>
            </Button>
          </div>
        )}
        <div data-slot="project-file-editor-actions">
          {reference && (
            <Button variant="ghost" size="compact" onClick={reference}>
              <ChatCircle size={14} aria-hidden="true" />
              <T>Reference in chat</T>
            </Button>
          )}
          {hasDocument && (
            <>
              <Button
                variant="ghost"
                size="compact"
                disabled={saving || !state.isDirty || state.conflict !== null}
                onClick={editor.discard}
              >
                <T>Discard</T>
              </Button>
              <Button
                size="compact"
                disabled={!canSave}
                onClick={() => void editor.save()}
                aria-keyshortcuts="Meta+S Control+S"
              >
                {saving ? <T>Saving…</T> : <T>Save</T>}
              </Button>
            </>
          )}
        </div>
      </header>

      {props.draftProposal ? (
        <DraftProposalReviewBar
          proposal={props.draftProposal}
          baselineDigest={state.baselineRevision?.digest ?? null}
          {...(props.onReviewDraft
            ? {
                onApply: () => props.onReviewDraft!(props.draftProposal!.proposalId, "apply"),
                onReject: () => props.onReviewDraft!(props.draftProposal!.proposalId, "reject"),
              }
            : {})}
          {...(props.draftProposal.content != null
            ? { onAdjust: () => editor.changeDraft(props.draftProposal!.content!) }
            : {})}
        />
      ) : null}
      {hasDocument && writer && state.editingUnlocked && (
        <FileWriterBanner
          activeWriter={writer}
          {...(stop && { onStopWriter: stop })}
          {...(takeover ? { onTakeover: takeover } : {})}
          editingUnlocked={state.editingUnlocked}
          onUnlockEditing={editor.unlock}
          onRelockEditing={editor.relock}
        />
      )}
      {state.conflict && (
        <FileWriterBanner
          conflict={
            state.conflict.summary === "deleted" ? { summary: gt("The file was deleted") } : {}
          }
          {...(!saving && { onCompareDiff: editor.compare, onReloadFile: editor.reload })}
          {...(!readOnly && { onOverwriteFile: () => void editor.save(true) })}
        />
      )}
      {state.phase === "loading" && (
        <p data-slot="project-file-editor-notice" role="status">
          <T>Loading file…</T>
        </p>
      )}
      {state.phase === "unsupported" && (
        <p data-slot="project-file-editor-notice" role="status">
          <T>This file cannot be edited. Open a supported text file inside a project.</T>
        </p>
      )}
      {state.phase === "error" && (
        <div data-slot="project-file-editor-notice" role="alert">
          {state.failure === "read" ? (
            <>
              <span>
                <T>Could not read this file.</T>
              </span>
              <Button variant="secondary" size="compact" onClick={editor.retry}>
                <T>Retry</T>
              </Button>
            </>
          ) : (
            <T>Could not save this file. Your edits are still here.</T>
          )}
        </div>
      )}

      {hasDocument && (
        <>
          {!embedded && language?.markdown && (
            <div data-slot="project-file-editor-view-bar">
              <div
                data-slot="project-file-editor-view"
                role="group"
                aria-label={gt("Markdown view")}
              >
                <Button
                  variant="ghost"
                  size="micro"
                  aria-pressed={effectiveMarkdownView === "source"}
                  onClick={() => setMarkdownView("source")}
                >
                  <T>Source</T>
                </Button>
                <Button
                  variant="ghost"
                  size="micro"
                  aria-pressed={effectiveMarkdownView === "split"}
                  onClick={() => setMarkdownView("split")}
                >
                  <T>Split</T>
                </Button>
                <Button
                  variant="ghost"
                  size="micro"
                  aria-pressed={effectiveMarkdownView === "preview"}
                  onClick={() => setMarkdownView("preview")}
                >
                  <T>Preview</T>
                </Button>
              </div>
            </div>
          )}
          <div
            data-slot="writer-stage"
            data-ai-editing={writerLocked}
            data-project-file-editor-stage=""
          >
            <div data-slot="writer-content" data-view={effectiveMarkdownView}>
              {effectiveMarkdownView !== "preview" && (
                <SourceEditor
                  contents={state.draftContents}
                  readOnly={readOnly}
                  onChange={editor.changeDraft}
                />
              )}
              {effectiveMarkdownView !== "source" && (
                <div data-slot="project-file-editor-preview" aria-label={gt("Markdown preview")}>
                  <ChatMarkdown
                    text={state.draftContents}
                    cwd={undefined}
                    parseRawHtml={false}
                    theme={resolvedTheme}
                  />
                </div>
              )}
            </div>
            {writer && (
              <ActiveWriterVeil
                active={writerLocked}
                writer={writer}
                onUnlockEditing={editor.unlock}
                {...(stop && { onStopWriter: stop })}
                {...(takeover ? { onTakeover: takeover } : {})}
              />
            )}
          </div>
          {state.conflict?.showDiff && (
            <ConflictDiff path={relativePath} conflict={state.conflict} />
          )}
        </>
      )}
    </section>
  );
}

function SourceEditor({
  contents,
  readOnly,
  onChange,
}: {
  readonly contents: string;
  readonly readOnly: boolean;
  readonly onChange: (contents: string) => void;
}) {
  const gt = useGT();
  const helpId = useId();
  const gutter = useRef<HTMLDivElement>(null);
  const allowTab = useRef(false);
  const lineNumbers = contents
    .split(/\r\n|[\r\n]/u)
    .map((_, line) => line + 1)
    .join("\n");

  function indent(event: KeyboardEvent<HTMLTextAreaElement>) {
    const allowFocusMove = allowTab.current;
    allowTab.current = event.key === "Escape";
    if (
      event.key !== "Tab" ||
      readOnly ||
      allowFocusMove ||
      event.shiftKey ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    )
      return;
    event.preventDefault();
    const input = event.currentTarget;
    input.setRangeText("  ", input.selectionStart, input.selectionEnd, "end");
    onChange(input.value);
  }

  return (
    <div data-slot="project-file-editor-source">
      <div ref={gutter} data-slot="project-file-editor-gutter" aria-hidden="true">
        <pre>{lineNumbers}</pre>
      </div>
      <textarea
        aria-label={gt("File contents")}
        aria-describedby={readOnly ? undefined : helpId}
        autoCapitalize="off"
        autoComplete="off"
        spellCheck={false}
        wrap="off"
        value={contents}
        readOnly={readOnly}
        onChange={(event) => onChange(event.currentTarget.value)}
        onScroll={(event) => {
          if (gutter.current) gutter.current.scrollTop = event.currentTarget.scrollTop;
        }}
        onKeyDown={indent}
      />
      {!readOnly && (
        <span id={helpId} className="sr-only">
          <T>Press Escape then Tab to move focus out of the editor.</T>
        </span>
      )}
    </div>
  );
}

function ConflictDiff({
  path,
  conflict,
}: {
  readonly path: string;
  readonly conflict: FileSaveConflict;
}) {
  const gt = useGT();
  const patch = buildUnifiedConflictPatch(path, conflict.diskContents, conflict.localContents);
  const lines = patch.split("\n").slice(2);
  return (
    <section
      aria-label={gt("Disk compared with unsaved edits")}
      data-slot="project-file-editor-diff"
    >
      <DiffSurface
        files={[
          {
            id: path,
            path,
            status: conflict.summary === "deleted" ? "added" : "modified",
            patch,
            additions: lines.filter((line) => line.startsWith("+")).length,
            deletions: lines.filter((line) => line.startsWith("-")).length,
          },
        ]}
      />
    </section>
  );
}

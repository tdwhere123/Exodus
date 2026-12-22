import { createFileDraftSessions } from "@exodus/client-runtime/workspace";
import { T, useGT } from "gt-react";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useSyncExternalStore,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";

import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import {
  ActiveWriterVeil,
  WriterEditRecap,
  useFileWriterRecap,
} from "~/domains/files/writer-status/ActiveWriterVeil";
import {
  DraftProposalReviewBar,
  FileWriterBanner,
} from "~/domains/files/writer-status/FileWriterBanner";
import { DiffSurface } from "~/domains/git/diff-surface/DiffSurface";
import {
  fileInlineSelectionSource,
  InlineSelectionRoot,
} from "~/domains/interaction/selection/InlineSelectionRoot";
import { ChatCircle, FileText } from "~/ui/icons";
import { DocumentBreadcrumb } from "~/ui/navigation/DocumentBreadcrumb";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { useSurfaceTheme } from "~/ui/useSurfaceTheme";

import { CodeEditorHost, MarkdownWysiwygHost } from "./codeEditorHost";
import { FormatConversionButton, FormatConversionDialog } from "./FormatConversionDialog";

export { CodeEditorHost, FormatConversionButton, FormatConversionDialog, MarkdownWysiwygHost };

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
import { JsonStructureEditor, TableStructureEditor } from "./structuredEditors";
import { formatJsonText, structuredSaveBlock } from "./structuredDocument";
import {
  getProjectFileLanguage,
  isEditableProjectFile,
  projectFileEditorKind,
  tableDelimiter,
  type CodeEditorScrollTarget,
  type CodeEditorSelection,
  type FileEditorState,
  type ProjectFileEditorIo,
  type ProjectFileEditorProps,
} from "./editingTypes";
import { CurrentFileDetails } from "./observation/CurrentFileDetails";
import { createProjectFileEditorIo } from "./projectFileEditorIo";

const editorSelections = new WeakMap<object, CodeEditorSelection | null>();

function rememberSelection(holder: object, selection: CodeEditorSelection | null) {
  editorSelections.set(holder, selection);
}

function rememberedSelection(holder: object) {
  return editorSelections.get(holder) ?? null;
}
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

const retainDraft = (state: FileEditorState) =>
  state.isDirty || state.conflict !== null || state.phase === "saving";
const fileDraftSession = createFileDraftSessions(retainDraft);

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
  projectId,
  io: injectedIo,
  activeWriter = null,
  activeWriterId,
  onCleanRefresh,
}: ProjectFileEditorProps & {
  readonly editable: boolean;
  readonly onCleanRefresh?: (previousContents: string, nextContents: string) => void;
}) {
  const [defaultIo] = useState(() => createProjectFileEditorIo(environmentId));
  const io = injectedIo ?? defaultIo;
  const { readFile, writeFile } = io;
  const getDraftAccess = io.draftAccess;
  const access =
    projectId && getDraftAccess
      ? getDraftAccess(projectId, cwd)
      : {
          current: () => readFile,
          subscribe: () => () => {},
        };
  const scope = useSyncExternalStore(access.subscribe, access.current, () => null);
  const fileKey = JSON.stringify([environmentId, projectId, cwd, relativePath]);
  const [snapshot, setSnapshot] = useState(() => ({
    scope,
    document: createFileEditorState(editable),
  }));
  const document = snapshot.scope === scope ? snapshot.document : createFileEditorState(editable);
  const owner = useRef<ReturnType<typeof fileDraftSession> | null>(null);
  const detach = useRef<(() => void) | null>(null);
  const writerIdentity = activeWriter === null ? null : (activeWriterId ?? activeWriter);
  const [consent, setConsent] = useState({ scope, writerIdentity, unlocked: false });
  const sameWriter = consent.scope === scope && consent.writerIdentity === writerIdentity;
  const editingUnlocked = sameWriter && consent.unlocked;
  if (!sameWriter) setConsent({ scope, writerIdentity, unlocked: false });

  const pendingLoad = useRef<AbortController | null>(null);
  const writerLocked = activeWriter !== null && !editingUnlocked;
  // Consent belongs to this committed view and writer, not to every pane sharing the draft.
  const dispatchPermit = useRef<object | null>(null);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- retire a queued write before the replacement writer or unmounted editor can send it.
  useLayoutEffect(() => {
    dispatchPermit.current = scope && !writerLocked ? { writerIdentity } : null;
    return () => {
      dispatchPermit.current = null;
    };
  }, [scope, writerIdentity, writerLocked]);
  function readDocument(refresh = false) {
    pendingLoad.current?.abort();
    if (!scope || !editable) return;
    const before = owner.current?.current();
    pendingLoad.current = startEditorRead(cwd, relativePath, readFile, (loaded) => {
      if (access.current() !== scope) return;
      if (loaded.baselineVersionToken === null) {
        detach.current?.();
        owner.current = null;
        setSnapshot({ scope, document: loaded });
        return;
      }
      if (refresh && owner.current) {
        const latest = owner.current.current();
        if (latest && latest === before && !retainDraft(latest)) {
          if (latest.baselineContents !== loaded.baselineContents) {
            onCleanRefresh?.(latest.baselineContents, loaded.baselineContents);
          }
          owner.current.set(loaded);
        }
        return;
      }
      const session = fileDraftSession(scope, fileKey, loaded, access);
      owner.current = session;
      detach.current = session.attach((next) => {
        setSnapshot({ scope, document: next ?? createFileEditorState(editable) });
      });
    });
  }
  const readOnMount = useEffectEvent(readDocument);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- every editor mount must authorize a fresh file read before subscribing to a retained draft.
  useEffect(() => {
    if (!editable || scope === null) return;
    readOnMount();
    return () => {
      pendingLoad.current?.abort();
      detach.current?.();
      detach.current = null;
      owner.current = null;
    };
  }, [editable, scope]);

  const state: FileEditorState = { ...document, activeWriter, editingUnlocked };

  function update(change: (current: FileEditorState) => FileEditorState) {
    const session = owner.current;
    const current = session?.current();
    if (current && session) {
      const next = change({ ...current, activeWriter, editingUnlocked });
      session.set({ ...next, activeWriter: null, editingUnlocked: false });
    }
  }
  async function save(forceOverwrite = false) {
    const session = owner.current;
    const current = session?.current();
    if (!session || !current) return;
    const input = { ...current, activeWriter, editingUnlocked };
    if (resolveEffectiveReadOnly(input)) return;
    if (forceOverwrite ? input.conflict === null : input.conflict !== null || !input.isDirty)
      return;
    const permit = dispatchPermit.current;
    let refused = false;
    const maySend = () => {
      const allowed =
        permit !== null && dispatchPermit.current === permit && session.current() !== null;
      if (!allowed) refused = true;
      return allowed;
    };
    session.set({ ...current, phase: "saving" });
    const saveFile = forceOverwrite ? overwriteSave : saveWithConflictCheck;
    const result = await saveFile(
      input,
      { cwd, relativePath },
      { readFile, writeFile: (request) => writeFile(request, maySend) },
      {
        signal: session.signal,
        canWrite: maySend,
      },
    );
    session.set({ ...(refused ? current : result), activeWriter: null, editingUnlocked: false });
  }

  return {
    state,
    writerLocked,
    currentFile: scope ? io.currentFile : undefined,
    save,
    retry() {
      readDocument();
    },
    refreshCleanDocument() {
      readDocument(true);
    },
    unlock() {
      setConsent({ scope, writerIdentity, unlocked: true });
    },
    relock() {
      setConsent({ scope, writerIdentity, unlocked: false });
    },
    changeDraft(contents: string) {
      update((current) => changeFileDraft(current, contents));
    },
    discard() {
      update(discardFileDraft);
    },
    compare() {
      update(toggleCompareDiff);
    },
    reload() {
      update(reloadLatest);
    },
    conversion: injectedIo?.conversion ?? defaultIo.conversion,
  };
}

function EditorSession(props: ProjectFileEditorProps & { readonly editable: boolean }) {
  const gt = useGT();
  const {
    theme: { appearance: resolvedTheme },
    attachTheme,
  } = useSurfaceTheme();
  const { relativePath, projectId, embedded = false, onStopWriter, onReferenceInChat } = props;
  const writerRecap = useFileWriterRecap(relativePath, props.activeWriter ?? null);
  const [scrollTarget, setScrollTarget] = useState<CodeEditorScrollTarget | null>(null);
  const jumpToLine = (line: number | null) => {
    if (line !== null) setScrollTarget((prev) => ({ line, nonce: (prev?.nonce ?? 0) + 1 }));
  };
  const editor = useEditorSession({
    ...props,
    onCleanRefresh(previousContents, nextContents) {
      const summary = writerRecap.recordExternalChange(previousContents, nextContents);
      if (summary && props.activeWriter) jumpToLine(summary.firstChangedLine);
    },
  });
  const changeDraft = (contents: string) => {
    writerRecap.dismiss();
    editor.changeDraft(contents);
  };
  const refreshRevision = useRef(props.refreshRevision);
  const refreshCleanEditor = useEffectEvent(() => editor.refreshCleanDocument());
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- refreshes a clean editor after a confirmed external write without remounting a dirty buffer
  useEffect(() => {
    if (refreshRevision.current === props.refreshRevision) return;
    refreshRevision.current = props.refreshRevision;
    refreshCleanEditor();
  }, [props.refreshRevision]);
  const { state, writerLocked } = editor;
  const [markdownView, setMarkdownView] = useState<"source" | "rich" | "split" | "preview">(
    "source",
  );
  const [jsonView, setJsonView] = useState<"source" | "tree" | "form">("source");
  const [unfinishedNumbers, setUnfinishedNumbers] = useState<ReadonlySet<string>>(() => new Set());
  const [reportUnfinishedNumber] = useState(() => (path: string, unfinished: boolean) => {
    setUnfinishedNumbers((current) => {
      if (current.has(path) === unfinished) return current;
      const next = new Set(current);
      if (unfinished) next.add(path);
      else next.delete(path);
      return next;
    });
  });
  const [tableView, setTableView] = useState<"source" | "table">("table");
  const initialTableCell = props.initialTableCell ?? null;
  const cellEntry =
    initialTableCell === null ? null : `${initialTableCell.row}:${initialTableCell.column}`;
  const [previousCellEntry, setPreviousCellEntry] = useState(cellEntry);
  if (previousCellEntry !== cellEntry) {
    setPreviousCellEntry(cellEntry);
    if (cellEntry !== null) setTableView("table");
  }
  const [conversionOpen, setConversionOpen] = useState(false);
  const [selectionHolder] = useState(() => ({}));
  const effectiveMarkdownView = embedded && markdownView === "preview" ? "source" : markdownView;
  const language = props.editable ? getProjectFileLanguage(relativePath) : null;
  const kind = language ? projectFileEditorKind(relativePath) : null;
  const delimiter = tableDelimiter(relativePath);
  const hasDocument = state.baselineVersionToken !== null;
  const saving = state.phase === "saving";
  const readOnly = resolveEffectiveReadOnly(state);
  const structureError =
    kind === null ? null : structuredSaveBlock(kind, state.draftContents, delimiter);
  const canSave =
    hasDocument &&
    !readOnly &&
    state.isDirty &&
    state.conflict === null &&
    structureError === null &&
    unfinishedNumbers.size === 0;
  const showSource =
    kind === "code" ||
    (kind === "markdown" &&
      (effectiveMarkdownView === "source" || effectiveMarkdownView === "split")) ||
    (kind === "json" && jsonView === "source") ||
    (kind === "table" && tableView === "source");
  const writer = state.activeWriter;
  const stop = writer && onStopWriter ? () => onStopWriter(writer) : undefined;
  const requestTakeover = props.onTakeover;
  const takeover = requestTakeover
    ? () => {
        void requestTakeover().then((released) => {
          if (released) editor.refreshCleanDocument();
        });
      }
    : undefined;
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
        <div data-slot="project-file-editor-actions">
          {projectId && editor.currentFile && hasDocument && (
            <CurrentFileDetails
              key={state.baselineVersionToken}
              environmentId={props.environmentId}
              revision={
                state.isDirty || state.conflict || saving || writerLocked
                  ? null
                  : state.baselineRevision
              }
              diagnostics={kind === "json"}
              selection={() => (showSource ? rememberedSelection(selectionHolder) : null)}
              target={{ projectId, directory: props.cwd, relativePath }}
              read={editor.currentFile}
            />
          )}
          {hasDocument && editor.conversion ? (
            <FormatConversionButton onClick={() => setConversionOpen(true)} />
          ) : null}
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
          comparableBaselineContents={
            state.baselineVersionToken !== null &&
            props.draftProposal.resource.kind === "workspace_file" &&
            isEditableProjectFile(props.draftProposal.resource.relativePath)
              ? state.baselineContents
              : null
          }
          {...(props.onReviewDraft
            ? {
                ...(!state.isDirty && !saving && !readOnly
                  ? {
                      onApply: () => props.onReviewDraft!(props.draftProposal!.proposalId, "apply"),
                    }
                  : {}),
                onReject: () => props.onReviewDraft!(props.draftProposal!.proposalId, "reject"),
              }
            : {})}
          {...(props.draftProposal.content != null && !state.isDirty && !saving && !readOnly
            ? { onAdjust: () => changeDraft(props.draftProposal!.content!) }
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
          {hasDocument && structureError ? (
            <p data-slot="project-file-editor-notice" role="alert">
              {structureError}
            </p>
          ) : null}
          {hasDocument && kind === "markdown" && (
            <div data-slot="project-file-editor-view-bar">
              <LayoutChoices
                label={embedded ? gt("Markdown edit layout") : gt("Markdown view")}
                value={effectiveMarkdownView}
                options={
                  embedded
                    ? [
                        ["source", gt("Source")],
                        ["rich", gt("Rich text")],
                        ["split", gt("Split")],
                      ]
                    : [
                        ["source", gt("Source")],
                        ["rich", gt("Rich text")],
                        ["split", gt("Split")],
                        ["preview", gt("Preview")],
                      ]
                }
                onChange={setMarkdownView}
              />
            </div>
          )}
          {hasDocument && kind === "json" && (
            <div data-slot="project-file-editor-view-bar">
              <LayoutChoices
                label={gt("JSON view")}
                value={jsonView}
                options={[
                  ["source", gt("Source")],
                  ["tree", gt("Tree")],
                  ["form", gt("Form")],
                ]}
                onChange={setJsonView}
              />
              <Button
                variant="ghost"
                size="micro"
                disabled={readOnly || structureError !== null}
                onClick={() => {
                  const formatted = formatJsonText(state.draftContents);
                  if (formatted.ok) changeDraft(formatted.text);
                }}
              >
                <T>Format</T>
              </Button>
            </div>
          )}
          {hasDocument && kind === "table" && delimiter && (
            <div data-slot="project-file-editor-view-bar">
              <LayoutChoices
                label={gt("Table view")}
                value={tableView}
                options={[
                  ["table", gt("Table")],
                  ["source", gt("Source")],
                ]}
                onChange={setTableView}
              />
            </div>
          )}
          <div
            data-slot="writer-stage"
            data-ai-editing={writerLocked}
            data-project-file-editor-stage=""
          >
            <InlineSelectionRoot
              source={fileInlineSelectionSource({
                path: relativePath,
                ...(projectId ? { projectId } : {}),
                getText: () => state.draftContents,
                readOffsets: () => rememberedSelection(selectionHolder),
              })}
            >
              <div
                data-slot="writer-content"
                data-view={kind === "markdown" ? effectiveMarkdownView : "source"}
              >
                {showSource && (
                  <div data-slot="project-file-editor-source" data-draft={state.draftContents}>
                    <CodeEditorHost
                      contents={state.draftContents}
                      readOnly={readOnly}
                      language={language?.label ?? ""}
                      label={gt("File contents")}
                      highlightedLines={writerRecap.recap?.summary.changedLines}
                      scrollToLine={scrollTarget}
                      onChange={changeDraft}
                      onSelection={(selection) => {
                        rememberSelection(selectionHolder, selection);
                      }}
                    />
                    {!readOnly && (
                      <span className="sr-only">
                        <T>Press Escape then Tab to move focus out of the editor.</T>
                      </span>
                    )}
                  </div>
                )}
                {kind === "markdown" && effectiveMarkdownView === "rich" && (
                  <MarkdownWysiwygHost
                    contents={state.draftContents}
                    readOnly={readOnly}
                    label={gt("Rich text")}
                    onChange={changeDraft}
                  />
                )}
                {kind === "markdown" &&
                  effectiveMarkdownView !== "source" &&
                  effectiveMarkdownView !== "rich" && (
                    <div
                      data-slot="project-file-editor-preview"
                      aria-label={gt("Markdown preview")}
                    >
                      <ChatMarkdown
                        text={state.draftContents}
                        cwd={undefined}
                        parseRawHtml={false}
                        theme={resolvedTheme}
                      />
                    </div>
                  )}
                {kind === "json" && jsonView !== "source" && (
                  <JsonStructureEditor
                    contents={state.draftContents}
                    readOnly={readOnly}
                    mode={jsonView}
                    onChange={changeDraft}
                    onUnfinished={reportUnfinishedNumber}
                  />
                )}
                {kind === "table" && tableView === "table" && delimiter && (
                  <TableStructureEditor
                    key={cellEntry}
                    contents={state.draftContents}
                    delimiter={delimiter}
                    readOnly={readOnly}
                    initialCell={initialTableCell}
                    onChange={changeDraft}
                  />
                )}
              </div>
            </InlineSelectionRoot>
            {writer && (
              <ActiveWriterVeil
                active={writerLocked}
                writer={writer}
                editSummary={writerRecap.recap?.summary}
                onJumpToChange={
                  showSource && writerRecap.recap?.summary.firstChangedLine != null
                    ? () => jumpToLine(writerRecap.recap!.summary.firstChangedLine)
                    : undefined
                }
                onUnlockEditing={editor.unlock}
                {...(stop && { onStopWriter: stop })}
                {...(takeover ? { onTakeover: takeover } : {})}
              />
            )}
            {!writer && writerRecap.recap && (
              <WriterEditRecap
                writer={writerRecap.recap.writer}
                summary={writerRecap.recap.summary}
                comparing={writerRecap.comparing}
                onJumpToChange={
                  showSource && writerRecap.recap.summary.firstChangedLine != null
                    ? () => jumpToLine(writerRecap.recap!.summary.firstChangedLine)
                    : undefined
                }
                onToggleCompare={writerRecap.toggleCompare}
                onDismiss={writerRecap.dismiss}
              />
            )}
          </div>
          {state.conflict?.showDiff ? (
            <FileDiffSection
              ariaLabel={gt("Disk compared with unsaved edits")}
              path={relativePath}
              previousContents={state.conflict.diskContents}
              nextContents={state.conflict.localContents}
              status={state.conflict.summary === "deleted" ? "added" : "modified"}
            />
          ) : writerRecap.comparing && writerRecap.recap ? (
            <FileDiffSection
              ariaLabel={gt("Changes by {name}", { name: writerRecap.recap.writer.name })}
              path={relativePath}
              previousContents={writerRecap.recap.summary.previousContents}
              nextContents={writerRecap.recap.summary.nextContents}
              status="modified"
            />
          ) : null}
        </>
      )}
      {conversionOpen && editor.conversion ? (
        <FormatConversionDialog
          open
          onOpenChange={setConversionOpen}
          relativePath={relativePath}
          cwd={props.cwd}
          conversion={editor.conversion}
        />
      ) : null}
    </section>
  );
}

function LayoutChoices<Value extends string>({
  label,
  value,
  options,
  onChange,
}: {
  readonly label: string;
  readonly value: Value;
  readonly options: readonly (readonly [Value, string])[];
  readonly onChange: (value: Value) => void;
}) {
  return (
    <div data-slot="project-file-editor-view" role="group" aria-label={label}>
      {options.map(([option, text]) => (
        <Button
          key={option}
          variant="ghost"
          size="micro"
          aria-pressed={value === option}
          onClick={() => onChange(option)}
        >
          {text}
        </Button>
      ))}
    </div>
  );
}

function FileDiffSection({
  ariaLabel,
  path,
  previousContents,
  nextContents,
  status,
}: {
  readonly ariaLabel: string;
  readonly path: string;
  readonly previousContents: string;
  readonly nextContents: string;
  readonly status: "added" | "modified";
}) {
  const patch = buildUnifiedConflictPatch(path, previousContents, nextContents);
  const lines = patch.split("\n").slice(2);
  return (
    <section aria-label={ariaLabel} data-slot="project-file-editor-diff">
      <DiffSurface
        files={[
          {
            id: path,
            path,
            status,
            patch,
            additions: lines.filter((line) => line.startsWith("+")).length,
            deletions: lines.filter((line) => line.startsWith("-")).length,
          },
        ]}
      />
    </section>
  );
}

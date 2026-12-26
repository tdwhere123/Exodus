import { T, useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent } from "react";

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
import {
  FormatConversionButton,
  FormatConversionDialog,
} from "./conversion/FormatConversionDialog";

import { buildUnifiedConflictPatch, resolveEffectiveReadOnly } from "./editingController";
import { JsonStructureEditor, TableStructureEditor } from "./structuredEditors";
import { formatJsonText, structuredSaveBlock } from "./structuredDocument";
import {
  getProjectFileLanguage,
  isEditableProjectFile,
  projectFileEditorKind,
  tableDelimiter,
  type CodeEditorScrollTarget,
  type CodeEditorSelection,
  type ProjectFileEditorProps,
} from "./editingTypes";
import { CurrentFileDetails } from "./observation/CurrentFileDetails";
import { useEditorSession } from "./session/useEditorSession";
import "./editing.css";

export { CodeEditorHost, FormatConversionButton, FormatConversionDialog, MarkdownWysiwygHost };
export { isFileDraftBlocked, useFileDraftBlocked } from "./session/useEditorSession";

const editorSelections = new WeakMap<object, CodeEditorSelection | null>();

function rememberSelection(holder: object, selection: CodeEditorSelection | null) {
  editorSelections.set(holder, selection);
}

function rememberedSelection(holder: object) {
  return editorSelections.get(holder) ?? null;
}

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
  const numberDrafts = state.numberDrafts;
  const reportNumberDraft = editor.changeNumberDraft;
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
    numberDrafts.size === 0;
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
        {(state.isDirty || numberDrafts.size > 0) && (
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
                state.isDirty || numberDrafts.size > 0 || state.conflict || saving || writerLocked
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
            <FormatConversionButton
              disabled={state.isDirty || numberDrafts.size > 0}
              onClick={() => setConversionOpen(true)}
            />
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
                disabled={
                  saving || (!state.isDirty && numberDrafts.size === 0) || state.conflict !== null
                }
                onClick={() => {
                  editor.discard();
                }}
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
                ...(!state.isDirty && numberDrafts.size === 0 && !saving && !readOnly
                  ? {
                      onApply: () => props.onReviewDraft!(props.draftProposal!.proposalId, "apply"),
                    }
                  : {}),
                onReject: () => props.onReviewDraft!(props.draftProposal!.proposalId, "reject"),
              }
            : {})}
          {...(props.draftProposal.content != null &&
          !state.isDirty &&
          numberDrafts.size === 0 &&
          !saving &&
          !readOnly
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
          {...(!readOnly &&
            structureError === null &&
            numberDrafts.size === 0 && { onOverwriteFile: () => void editor.save(true) })}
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
          {numberDrafts.size > 0 ? (
            <div data-slot="project-file-editor-notice">
              <p>
                <T>
                  Correct or discard unfinished numbers before saving. Switch to Form or Tree to
                  correct them.
                </T>
              </p>
              {[...numberDrafts].map(([path, draft]) => (
                <div key={path}>
                  <code>
                    {path}: {draft}
                  </code>{" "}
                  <Button
                    variant="ghost"
                    size="micro"
                    onClick={() => reportNumberDraft(path, null)}
                  >
                    {gt("Discard unfinished number at {path}", { path })}
                  </Button>
                </div>
              ))}
            </div>
          ) : null}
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
                    numberDrafts={numberDrafts}
                    onNumberDraft={reportNumberDraft}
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
export { ConversionLossReview } from "./conversion/ConversionLossReview";
export { JsonStructureEditor, TableStructureEditor } from "./structuredEditors";
export { structuredSaveBlock } from "./structuredDocument";

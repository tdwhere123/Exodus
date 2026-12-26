import type { AskForRevision, DocumentCommand, OpenDocument } from "./documentTypes";
import type { BotId } from "@exodus/contracts/protocol/identity";
import { T, useGT, useLocale } from "gt-react";
import { useState } from "react";
import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import {
  CodeEditorHost,
  MarkdownWysiwygHost,
  structuredSaveBlock,
  JsonStructureEditor,
  TableStructureEditor,
} from "~/domains/editing/ProjectFileEditor";
import {
  projectFileEditorKind,
  tableDelimiter,
  type CodeEditorSelection,
} from "~/domains/editing/editingTypes";
import { DocumentCollaboration } from "./DocumentCollaboration";
import type { Delivery } from "./MessageDocument";
import { CaretLeft, Code, Star } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";

export function DailyDocument({
  file,
  bots,
  ask,
  execute,
  delivery,
  onRefresh,
  canWrite,
  busy,
  onChange,
  compare,
  latest,
  onUseLatest,
  onBack,
  onDiscard,
  onSave,
  favorite,
  onFavorite,
}: {
  file: OpenDocument;
  bots: readonly { botId: BotId; name: string }[];
  ask: AskForRevision | undefined;
  execute: DocumentCommand;
  delivery: Delivery | null;
  onRefresh: () => Promise<void>;
  canWrite: boolean;
  busy: boolean;
  onChange: (value: string) => void;
  compare?: (() => void) | undefined;
  latest?: string | undefined;
  onUseLatest?: (() => void) | undefined;
  onBack: () => void;
  onDiscard: () => void;
  onSave: () => void;
  favorite: boolean;
  onFavorite: () => void;
}) {
  const gt = useGT();
  const zh = useLocale().startsWith("zh");
  const [tools, setTools] = useState(!!delivery);
  const [selection, setSelection] = useState<CodeEditorSelection | null>(null);
  const [source, setSource] = useState(false);
  const [split, setSplit] = useState(false);
  const [structure, setStructure] = useState<"tree" | "form" | "table" | null>(null);
  const [numbers, setNumbers] = useState<ReadonlyMap<string, string>>(new Map());
  const dirty = file.original !== file.contents;
  const label = file.document.title;
  const markdown = /\.(md|mdx|markdown)$/i.test(label);
  const kind = projectFileEditorKind(label);
  const delimiter = tableDelimiter(label);
  const invalid = kind && dirty ? structuredSaveBlock(kind, file.contents, delimiter) : null;
  const blocked = !!invalid || !!numbers.size;
  const editor = { contents: file.contents, label, readOnly: busy || !canWrite, onChange };
  return (
    <div
      data-slot="daily-document"
      onKeyDown={(event) => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
          event.preventDefault();
          if (dirty && canWrite && !busy && !blocked) onSave();
        }
      }}
    >
      <header>
        <Button
          size="icon-sm"
          variant="ghost-muted"
          aria-label={gt("Back to files")}
          disabled={busy || dirty}
          onClick={onBack}
        >
          <CaretLeft size={16} />
        </Button>
        <strong>{label}</strong>
        {markdown && (
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-label={gt("Markdown source")}
            aria-pressed={source}
            onClick={() => {
              setSplit(false);
              setSource(!source);
              setSelection(null);
            }}
          >
            <Code size={16} />
          </Button>
        )}
        {markdown && (
          <Button
            size="compact"
            variant="ghost"
            aria-pressed={split}
            onClick={() => {
              setSplit(!split);
              setSource(true);
            }}
          >
            {zh ? gt("分屏") : gt("Split")}
          </Button>
        )}
        {(kind === "json" || kind === "table") && (
          <select
            aria-label={zh ? gt("编辑模式") : gt("Editor mode")}
            disabled={!!numbers.size}
            value={structure ?? "source"}
            onChange={(event) => {
              const mode = event.currentTarget.value;
              setSelection(null);
              setStructure(mode === "table" || mode === "tree" || mode === "form" ? mode : null);
            }}
          >
            <option value="source">{gt("Source")}</option>
            {kind === "json" ? (
              <>
                <option value="tree">{zh ? gt("树状") : gt("Tree")}</option>
                <option value="form">{zh ? gt("表单") : gt("Form")}</option>
              </>
            ) : (
              <option value="table">{zh ? gt("表格") : gt("Table")}</option>
            )}
          </select>
        )}
        <Button
          size="compact"
          variant="ghost"
          aria-expanded={tools}
          onClick={() => setTools(!tools)}
        >
          {zh ? gt("文档操作") : gt("Document actions")}
        </Button>
        <Button
          size="icon-sm"
          variant="ghost-muted"
          aria-label={gt("Favorite")}
          aria-pressed={favorite}
          onClick={onFavorite}
        >
          <Star size={15} />
        </Button>
        {dirty && (
          <>
            <Button variant="ghost" size="compact" disabled={busy} onClick={onDiscard}>
              <T>Discard</T>
            </Button>
            <Button size="compact" disabled={busy || !canWrite || blocked} onClick={onSave}>
              {busy ? gt("Saving…") : gt("Save")}
            </Button>
          </>
        )}
      </header>
      {invalid && <p role="alert">{invalid}</p>}
      {tools && (
        <DocumentCollaboration
          key={file.digest + file.mtimeNs}
          file={file}
          canWrite={canWrite}
          busy={busy || !!numbers.size}
          bots={bots}
          execute={execute}
          delivery={delivery}
          selection={selection}
          ask={ask}
          onRefresh={onRefresh}
        />
      )}
      {compare ? (
        <section className="space-y-2 border-b border-(--ex-border) px-4 py-2">
          <Button variant="ghost" size="compact" disabled={busy} onClick={compare}>
            <T>Compare with the current file</T>
          </Button>
          {latest === undefined ? null : (
            <>
              <pre className="max-h-28 overflow-auto whitespace-pre-wrap text-(length:--ex-text-ui)">
                {latest}
              </pre>
              <Button
                variant="ghost"
                size="compact"
                disabled={!canWrite || busy}
                onClick={onUseLatest}
              >
                <T>Use current version as the base</T>
              </Button>
            </>
          )}
        </section>
      ) : null}
      {structure === "table" && delimiter ? (
        <TableStructureEditor {...editor} delimiter={delimiter} />
      ) : structure === "tree" || structure === "form" ? (
        <JsonStructureEditor
          {...editor}
          mode={structure}
          numberDrafts={numbers}
          onNumberDraft={(path, draft) =>
            setNumbers((current) => {
              const next = new Map(current);
              if (draft === null) next.delete(path);
              else next.set(path, draft);
              return next;
            })
          }
        />
      ) : markdown && !source ? (
        <MarkdownWysiwygHost {...editor} />
      ) : (
        <div className="flex min-h-0 flex-1">
          <div data-slot="project-file-editor-source" className="min-w-0">
            <CodeEditorHost
              {...editor}
              language={label.split(".").at(-1) ?? ""}
              onSelection={setSelection}
            />
          </div>
          {split && (
            <div
              data-slot="project-file-editor-preview"
              className="min-w-0 flex-1 overflow-auto"
              aria-label={zh ? gt("Markdown 预览") : gt("Markdown preview")}
            >
              <ChatMarkdown text={file.contents} cwd={undefined} parseRawHtml={false} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

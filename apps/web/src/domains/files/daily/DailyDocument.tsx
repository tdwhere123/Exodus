import type { WorkbenchDocument } from "@exodus/contracts/workspace";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { CodeEditorHost, MarkdownWysiwygHost } from "~/domains/editing/ProjectFileEditor";
import { CaretLeft, Code, Star } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";

export interface OpenDocument {
  readonly document: WorkbenchDocument;
  readonly contents: string;
  readonly original: string;
  readonly digest: string;
  readonly mtimeNs: string;
}
export function DailyDocument({
  file,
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
  const [source, setSource] = useState(false);
  const dirty = file.original !== file.contents;
  const label = file.document.title;
  const markdown = /\.(md|markdown)$/i.test(label);
  const editor = { contents: file.contents, label, readOnly: busy || !canWrite, onChange };
  return (
    <div
      data-slot="daily-document"
      onKeyDown={(event) => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
          event.preventDefault();
          if (dirty && canWrite && !busy) onSave();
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
            onClick={() => setSource(!source)}
          >
            <Code size={16} />
          </Button>
        )}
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
            <Button size="compact" disabled={busy || !canWrite} onClick={onSave}>
              {busy ? gt("Saving…") : gt("Save")}
            </Button>
          </>
        )}
      </header>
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
      {markdown && !source ? (
        <MarkdownWysiwygHost {...editor} />
      ) : (
        <div data-slot="project-file-editor-source">
          <CodeEditorHost
            {...editor}
            language={label.split(".").at(-1) ?? ""}
            onSelection={() => {}}
          />
        </div>
      )}
    </div>
  );
}

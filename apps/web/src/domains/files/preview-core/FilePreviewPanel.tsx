import type { FileOptions } from "@pierre/diffs/react";
import { T, Var } from "gt-react";
import type { ReactNode } from "react";
import { Spinner } from "~/ui/layout/spinner";
import type { RenderDocumentFrame, RenderExpandedImage, RenderMermaid } from "./previewRenderers";
import { MermaidFilePreview } from "./data/MermaidFilePreview";
import { DelimitedTablePreview } from "./data/DelimitedTablePreview";
import {
  fileInlineSelectionSource,
  InlineSelectionRoot,
} from "~/domains/interaction/selection/InlineSelectionRoot";
import SourceFilePreview from "./source/ReadOnlySourcePreview";
import { readRenderedMarkdownSpan } from "~/domains/interaction/selection/renderedMarkdownSelection";

type WorkspacePreview =
  | { kind: "resource"; render: () => ReactNode }
  | { kind: "documentFrame"; render: (renderDocumentFrame: RenderDocumentFrame) => ReactNode }
  | { kind: "error"; message: string; attemptedPath: string | null; workspaceFolder: string | null }
  | { kind: "loading" }
  | {
      kind: "text";
      name: string;
      projectId?: string | undefined;
      text: string;
      delimiter: "," | "\t" | null;
      format: "mermaid" | "markdown" | "table" | "source" | "editor";
      cacheKey?: string | undefined;
      onPostRender: FileOptions<unknown, undefined>["onPostRender"];
      wordWrap: boolean;
      renderEditor: () => ReactNode;
    };

export function FilePreviewPanel({
  preview,
  renderMarkdown,
  renderDocumentFrame,
  renderMermaid,
  renderExpandedImage,
  onActivateTableCell,
}: {
  readonly preview: WorkspacePreview | null;
  readonly renderDocumentFrame: RenderDocumentFrame;
  readonly renderMarkdown: () => ReactNode;
  readonly renderMermaid: RenderMermaid;
  readonly renderExpandedImage: RenderExpandedImage;
  readonly onActivateTableCell?: ((row: number, column: number) => void) | undefined;
}): ReactNode {
  if (!preview) return null;
  switch (preview.kind) {
    case "error":
      return <FilePreviewError failure={preview} />;
    case "loading":
      return (
        <div className="flex min-h-0 flex-1 items-center justify-center text-(--ex-text-muted)">
          <Spinner size="lg" />
        </div>
      );
    case "text":
      switch (preview.format) {
        case "mermaid":
          return (
            <MermaidFilePreview
              text={preview.text}
              renderMermaid={renderMermaid}
              renderExpandedImage={renderExpandedImage}
            />
          );
        case "markdown":
          return (
            <InlineSelectionRoot
              source={fileInlineSelectionSource({
                path: preview.name,
                projectId: preview.projectId,
                getText: () => preview.text,
                readRenderedSpan: readRenderedMarkdownSpan,
              })}
            >
              {renderMarkdown()}
            </InlineSelectionRoot>
          );
        case "table":
          return (
            preview.delimiter && (
              <DelimitedTablePreview
                key={preview.name}
                name={preview.name}
                text={preview.text}
                delimiter={preview.delimiter}
                {...(onActivateTableCell ? { onActivateCell: onActivateTableCell } : {})}
              />
            )
          );
        case "source":
          return (
            <SourceFilePreview
              name={preview.name}
              projectId={preview.projectId}
              text={preview.text}
              {...(preview.cacheKey ? { cacheKey: preview.cacheKey } : {})}
              onPostRender={preview.onPostRender}
              wordWrap={preview.wordWrap}
            />
          );
        case "editor":
          return preview.renderEditor();
      }
      break;
    case "documentFrame":
      return preview.render(renderDocumentFrame);
    case "resource":
      return preview.render();
  }
}

function FilePreviewError({
  failure,
}: {
  readonly failure: Extract<WorkspacePreview, { kind: "error" }>;
}) {
  return (
    <div role="alert" className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col overflow-auto">
      <div className="my-auto flex shrink-0 flex-col gap-3 px-6 py-6 text-center text-xs leading-relaxed">
        <p className="text-destructive">{failure.message}</p>
        {failure.attemptedPath ? (
          <p className="text-muted-foreground">
            <T>
              Attempted path
              <code className="block break-all font-mono text-foreground select-all">
                <Var>{failure.attemptedPath}</Var>
              </code>
            </T>
          </p>
        ) : null}
        {failure.workspaceFolder !== null ? (
          <p className="text-muted-foreground">
            <T>
              Workspace folder:{" "}
              <code className="break-all font-mono select-all">
                <Var>{failure.workspaceFolder}</Var>
              </code>
              . Check the link's path or locate the file in Files.
            </T>
          </p>
        ) : null}
      </div>
    </div>
  );
}

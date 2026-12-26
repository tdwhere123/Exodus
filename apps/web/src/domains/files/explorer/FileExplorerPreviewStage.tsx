import type { AssetResource } from "@exodus/contracts/content";
import type { DraftProposal } from "@exodus/contracts/workspace";
import type { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import { maskMarkdownFrontmatter } from "@exodus/shared/markdownFrontmatter";
import { T, useGT } from "gt-react";
import { useContext, type ComponentProps, type ReactNode } from "react";
import { CodeDisplayContext } from "~/ui/code/CodeDisplayContext";
import { BrowserDocumentFrame } from "~/domains/conversation/html-frame/BrowserDocumentFrame";
import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import { ProjectFileEditor } from "~/domains/editing/ProjectFileEditor";
import { isEditableProjectFile, type ProjectFileEditorIo } from "~/domains/editing/editingTypes";
import { FilePreviewPanel } from "~/domains/files/preview-core/FilePreviewPanel";
import { BinaryFilePreview } from "~/domains/files/preview-core/data/BinaryFilePreview";
import { DocumentFilePreview } from "~/domains/files/preview-core/documents/DocumentFilePreview";
import { OfficeFilePreview } from "~/domains/files/preview-core/documents/OfficeFilePreview";
import { AudioPreview } from "~/domains/files/preview-core/media/AudioPreview";
import { FontFilePreview } from "~/domains/files/preview-core/media/FontFilePreview";
import { PreviewImage } from "~/domains/files/preview-core/media/PreviewImage";
import type {
  RenderDocumentFrame,
  RenderExpandedImage,
  RenderMermaid,
  RenderPreviewMarkdown,
} from "~/domains/files/preview-core/previewRenderers";
import {
  ActiveWriterVeil,
  WriterEditRecap,
  buildFileEditSummaryPatch,
  usePreviewWriterRecap,
} from "~/domains/files/writer-status/ActiveWriterVeil";
import { DraftProposalReviewBar } from "~/domains/files/writer-status/DraftProposalReview";
import {
  FileWriterBanner,
  type ActiveFileWriter,
} from "~/domains/files/writer-status/FileWriterBanner";
import { File, FolderSimple, Warning, WarningOctagon } from "~/ui/icons";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/ui/layout/empty";
import { ScrollArea } from "~/ui/layout/scroll-area";
import { Dialog, DialogPopup, DialogTitle } from "~/ui/overlays/dialog";
import { Button } from "~/ui/primitives/button";
import {
  buildReferencePayloadFromCitation,
  type ChatFileReferencePayload,
  type FileAvailabilityStatus,
  type ResolvedFilePreviewMode,
} from "./fileExplorerProjection";

type WorkspacePreview = NonNullable<ComponentProps<typeof FilePreviewPanel>["preview"]>;

export interface FileExplorerPreviewContent {
  readonly readOnly?: "gb18030" | "binary";
  readonly text?: string | null;
  readonly digest?: string;
  readonly cacheKey?: string;
  readonly mimeType?: string;
  readonly truncated?: boolean;
  readonly byteLength?: number;
  readonly assetSrc?: string | null;
  readonly resource?: AssetResource | null;
  readonly workspaceMutationId?: string | null;
}

export interface FileExplorerPreviewStageProps {
  readonly selectedPath: string | null;
  readonly fileStatus: FileAvailabilityStatus;
  readonly fileLoading: boolean;
  readonly fileError?: string | null | undefined;
  readonly resolvedMode: ResolvedFilePreviewMode | null;
  readonly isEditing: boolean;
  readonly draftBlocked?: boolean;
  readonly retainEditor?: boolean;
  readonly canEdit: boolean;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly cwd?: string | null | undefined;
  readonly theme: "light" | "dark";
  readonly previewContent?: FileExplorerPreviewContent | null | undefined;
  readonly activeWriter?: ActiveFileWriter | null | undefined;
  readonly activeWriterId?: string | undefined;
  readonly editorIo?: ProjectFileEditorIo | undefined;
  readonly renderMarkdown?: RenderPreviewMarkdown | undefined;
  readonly renderMermaid?: RenderMermaid | undefined;
  readonly renderDocumentFrame?: RenderDocumentFrame | undefined;
  readonly renderExpandedImage?: RenderExpandedImage | undefined;
  readonly onEnterEditMode: () => void;
  readonly onActivateTableCell?: ((row: number, column: number) => void) | undefined;
  readonly initialTableCell?: { readonly row: number; readonly column: number } | null;
  readonly onRefresh?: (() => void) | undefined;
  readonly onReloadFile?: (() => void) | undefined;
  readonly onReferenceInChat?: ((payload: ChatFileReferencePayload) => void) | undefined;
  readonly onStopWriter?: ((writer: ActiveFileWriter) => void) | undefined;
  readonly onTakeover?: (() => Promise<boolean>) | undefined;
  readonly reloadToken?: number | undefined;
  readonly draftProposal?: DraftProposal | null | undefined;
  readonly onReviewDraft?: ((proposalId: string, decision: "apply" | "reject") => void) | undefined;
}

function DefaultExpandedImageModal({
  src,
  name,
  onClose,
}: {
  readonly src: string;
  readonly name: string;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup variant="media" showCloseButton={false} bottomStickOnMobile={false}>
        <DialogTitle className="sr-only">{gt("Expanded image preview")}</DialogTitle>
        <img src={src} alt={name} className="max-h-[80vh] max-w-[90vw] object-contain" />
      </DialogPopup>
    </Dialog>
  );
}

function ExplorerMermaidFallback({ source }: { readonly source: string }) {
  return (
    <ScrollArea scrollFade>
      <div className="p-4">
        <p className="mb-2 text-xs text-(color:--ex-text-muted)">
          <T>Mermaid diagram preview</T>
        </p>
        <pre data-slot="file-explorer-code-fallback">{source}</pre>
      </div>
    </ScrollArea>
  );
}

function ExplorerMarkdownPreview({
  text,
  cwd,
  environmentId,
  theme,
}: {
  readonly text: string;
  readonly cwd: string | undefined;
  readonly environmentId: EnvironmentId | undefined;
  readonly theme: "light" | "dark";
}) {
  return (
    <ScrollArea scrollFade scrollbarGutter>
      <div data-slot="file-explorer-markdown-wrap">
        <ChatMarkdown
          text={maskMarkdownFrontmatter(text)}
          cwd={cwd}
          environmentId={environmentId}
          theme={theme}
        />
      </div>
    </ScrollArea>
  );
}

function FileExplorerStatusScreen({
  status,
  fileError,
  onRefresh,
  onReloadFile,
}: {
  readonly status: Exclude<FileAvailabilityStatus, "ready" | "changed">;
  readonly fileError?: string | null | undefined;
  readonly onRefresh?: (() => void) | undefined;
  readonly onReloadFile?: (() => void) | undefined;
}) {
  if (status === "no_project") {
    return (
      <div data-slot="file-explorer-state-card" data-status="no_project">
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <FolderSimple size={20} />
            </EmptyMedia>
            <EmptyTitle>
              <T>Project workspace required</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>Attach a project folder to browse and edit files.</T>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  if (status === "revoked") {
    return (
      <div data-slot="file-explorer-state-card" data-status="revoked">
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <WarningOctagon size={20} />
            </EmptyMedia>
            <EmptyTitle>
              <T>Project access revoked</T>
            </EmptyTitle>
            <EmptyDescription>
              {fileError ?? <T>File access for this folder is no longer available.</T>}
            </EmptyDescription>
          </EmptyHeader>
          {onRefresh && (
            <EmptyContent>
              <Button variant="secondary" size="sm" onClick={onRefresh}>
                <T>Retry access</T>
              </Button>
            </EmptyContent>
          )}
        </Empty>
      </div>
    );
  }

  return (
    <div data-slot="file-explorer-state-card" data-status="missing">
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Warning size={20} />
          </EmptyMedia>
          <EmptyTitle>
            <T>File missing on disk</T>
          </EmptyTitle>
          <EmptyDescription>{fileError ?? <T>This file was moved or deleted.</T>}</EmptyDescription>
        </EmptyHeader>
        {(onReloadFile || onRefresh) && (
          <EmptyContent>
            {onReloadFile && (
              <Button variant="secondary" size="sm" onClick={onReloadFile}>
                <T>Check again</T>
              </Button>
            )}
            {onRefresh && (
              <Button variant="ghost" size="sm" onClick={onRefresh}>
                <T>Refresh list</T>
              </Button>
            )}
          </EmptyContent>
        )}
      </Empty>
    </div>
  );
}

function buildResourcePreview(input: {
  readonly path: string;
  readonly resolvedMode: ResolvedFilePreviewMode;
  readonly content: FileExplorerPreviewContent | null | undefined;
  readonly environmentId: EnvironmentId | null | undefined;
  readonly renderExpandedImage: RenderExpandedImage;
  readonly renderMarkdown: (text: string) => ReactNode;
  readonly gt: ReturnType<typeof useGT>;
}): WorkspacePreview {
  const { path, resolvedMode, content, environmentId, renderExpandedImage, renderMarkdown, gt } =
    input;
  const assetSrc = content?.assetSrc ?? null;
  const { previewKind, officeKind, binaryKind } = resolvedMode;

  if (previewKind === "pdf" || previewKind === "html") {
    if (content?.resource && environmentId) {
      return {
        kind: "documentFrame",
        render: (renderDocumentFrame: RenderDocumentFrame) => (
          <DocumentFilePreview
            environmentId={environmentId}
            resource={content.resource!}
            title={path}
            pdf={previewKind === "pdf"}
            documentId={`file-explorer:${path}`}
            workspaceMutationId={content.workspaceMutationId ?? null}
            renderDocumentFrame={renderDocumentFrame}
          />
        ),
      };
    }
    if (assetSrc) {
      return {
        kind: "documentFrame",
        render: (renderDocumentFrame: RenderDocumentFrame) =>
          renderDocumentFrame({
            src: assetSrc,
            title: path,
            pdf: previewKind === "pdf",
            documentId: `file-explorer:${path}`,
          }),
      };
    }
  }

  if (assetSrc) {
    if (previewKind === "image") {
      return {
        kind: "resource",
        render: () => (
          <PreviewImage
            src={assetSrc}
            name={path}
            {...(content?.mimeType ? { mimeType: content.mimeType } : {})}
            renderExpandedImage={renderExpandedImage}
          />
        ),
      };
    }
    if (previewKind === "audio") {
      return {
        kind: "resource",
        render: () => <AudioPreview src={assetSrc} name={path} />,
      };
    }
    if (previewKind === "video") {
      return {
        kind: "resource",
        render: () => (
          <div className="flex min-h-0 flex-1 items-center justify-center bg-(--ex-media-stage)">
            <video
              controls
              playsInline
              src={assetSrc}
              aria-label={path}
              className="max-h-full max-w-full"
            />
          </div>
        ),
      };
    }
    if (previewKind === "font") {
      return {
        kind: "resource",
        render: () => <FontFilePreview src={assetSrc} name={path} />,
      };
    }
    if (officeKind !== null) {
      return {
        kind: "resource",
        render: () => (
          <OfficeFilePreview
            src={assetSrc}
            name={path}
            kind={officeKind}
            {...(content?.byteLength !== undefined ? { sizeBytes: content.byteLength } : {})}
            renderMarkdown={({ text }) => renderMarkdown(text)}
          />
        ),
      };
    }
    if (binaryKind !== null) {
      return {
        kind: "resource",
        render: () => (
          <BinaryFilePreview
            src={assetSrc}
            name={path}
            kind={binaryKind}
            renderExpandedImage={renderExpandedImage}
          />
        ),
      };
    }
  }

  return {
    kind: "error",
    message: gt("Binary and rich media previews require a readable workspace file resource."),
    attemptedPath: path,
    workspaceFolder: null,
  };
}

export function FileExplorerPreviewStage(props: FileExplorerPreviewStageProps) {
  const gt = useGT();
  const { wordWrap } = useContext(CodeDisplayContext);
  const previewRecap = usePreviewWriterRecap(
    props.selectedPath,
    props.previewContent?.text,
    props.activeWriter ?? null,
  );
  const unavailable =
    props.fileStatus === "no_project" ||
    props.fileStatus === "revoked" ||
    props.fileStatus === "missing";
  const canShowFile = !unavailable && props.selectedPath !== null;
  const requestTakeover = props.onTakeover;
  const takeOverPreview = requestTakeover
    ? () => {
        void requestTakeover().then((released) => {
          if (released && props.canEdit) props.onEnterEditMode();
        });
      }
    : undefined;

  const renderMarkdownText = (text: string): ReactNode =>
    props.renderMarkdown ? (
      props.renderMarkdown({
        text,
        className: "p-6",
      })
    ) : (
      <ExplorerMarkdownPreview
        text={text}
        cwd={props.cwd ?? undefined}
        environmentId={props.environmentId ?? undefined}
        theme={props.theme}
      />
    );

  const renderExpandedImage: RenderExpandedImage =
    props.renderExpandedImage ??
    (({ src, name, onClose }) => (
      <DefaultExpandedImageModal src={src} name={name} onClose={onClose} />
    ));
  const renderMermaid: RenderMermaid =
    props.renderMermaid ?? (({ source }) => <ExplorerMermaidFallback source={source} />);
  const renderDocumentFrame: RenderDocumentFrame =
    props.renderDocumentFrame ?? ((input) => <BrowserDocumentFrame {...input} />);

  const buildWorkspacePreview = (): WorkspacePreview | null => {
    if (props.selectedPath === null || props.resolvedMode === null) return null;
    if (props.fileLoading) return { kind: "loading" };
    if (props.fileError && (props.previewContent?.text ?? null) === null) {
      return {
        kind: "error",
        message: props.fileError,
        attemptedPath: props.selectedPath,
        workspaceFolder: props.cwd ?? null,
      };
    }

    if (
      props.resolvedMode.mode === "media" ||
      props.resolvedMode.mode === "document" ||
      props.resolvedMode.mode === "binary"
    ) {
      return buildResourcePreview({
        path: props.selectedPath,
        resolvedMode: props.resolvedMode,
        content: props.previewContent,
        environmentId: props.environmentId,
        renderExpandedImage,
        renderMarkdown: renderMarkdownText,
        gt,
      });
    }

    const format: "mermaid" | "markdown" | "table" | "source" =
      props.resolvedMode.mode === "mermaid"
        ? "mermaid"
        : props.resolvedMode.mode === "markdown"
          ? "markdown"
          : props.resolvedMode.mode === "table" && props.resolvedMode.delimiter !== null
            ? "table"
            : "source";

    const revision = props.previewContent?.digest ?? props.previewContent?.workspaceMutationId;
    return {
      kind: "text",
      name: props.selectedPath,
      projectId: props.projectId ?? undefined,
      text: props.previewContent?.text ?? "",
      delimiter: props.resolvedMode.delimiter,
      format,
      cacheKey:
        props.previewContent?.cacheKey ??
        (revision ? JSON.stringify([props.cwd, props.selectedPath, revision]) : undefined),
      onPostRender: undefined,
      wordWrap,
      renderEditor: () => null,
    };
  };

  return (
    <div data-slot="file-explorer-stage">
      {props.fileStatus === "changed" && (
        <div data-slot="file-explorer-changed-banner" role="status">
          <div data-slot="file-explorer-banner-content">
            <Warning size={15} className="shrink-0" aria-hidden="true" />
            <span>
              {props.isEditing ? (
                <T>File changed on disk</T>
              ) : (
                <T>File changed on disk. Reload to review the latest contents.</T>
              )}
            </span>
          </div>
          {props.onReloadFile && (
            <Button variant="secondary" size="xs" onClick={props.onReloadFile}>
              <T>Reload</T>
            </Button>
          )}
        </div>
      )}

      {props.activeWriter && !props.isEditing && !canShowFile && (
        <FileWriterBanner
          activeWriter={props.activeWriter}
          {...(props.onStopWriter
            ? { onStopWriter: () => props.onStopWriter!(props.activeWriter!) }
            : {})}
          {...(takeOverPreview ? { onTakeover: takeOverPreview } : {})}
          {...(props.onReloadFile ? { onReloadFile: props.onReloadFile } : {})}
          {...(props.canEdit ? { onUnlockEditing: props.onEnterEditMode } : {})}
        />
      )}

      {!props.isEditing && canShowFile && props.draftProposal ? (
        <DraftProposalReviewBar
          proposal={props.draftProposal}
          baselineDigest={props.previewContent?.digest ?? null}
          comparableBaselineContents={
            props.draftProposal.resource.kind === "workspace_file" &&
            isEditableProjectFile(props.draftProposal.resource.relativePath) &&
            !props.previewContent?.readOnly &&
            !props.previewContent?.truncated
              ? (props.previewContent?.text ?? null)
              : null
          }
          {...(props.onReviewDraft
            ? {
                ...(!props.draftBlocked && !props.activeWriter && !props.previewContent?.readOnly
                  ? {
                      onApply: () => props.onReviewDraft!(props.draftProposal!.proposalId, "apply"),
                    }
                  : {}),
                onReject: () => props.onReviewDraft!(props.draftProposal!.proposalId, "reject"),
              }
            : {})}
        />
      ) : null}
      {unavailable ? (
        <FileExplorerStatusScreen
          status={props.fileStatus}
          fileError={props.fileError}
          onRefresh={props.onRefresh}
          onReloadFile={props.onReloadFile}
        />
      ) : props.selectedPath === null ? (
        <div data-slot="file-explorer-state-card" data-status="empty">
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <File size={20} />
              </EmptyMedia>
              <EmptyTitle>
                <T>Select a file</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>Choose a file from the project tree to inspect or edit it.</T>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </div>
      ) : !props.isEditing ? (
        <div data-slot="file-explorer-preview-shell" data-mode="preview">
          <FilePreviewPanel
            preview={buildWorkspacePreview()}
            renderMarkdown={() => renderMarkdownText(props.previewContent?.text ?? "")}
            renderDocumentFrame={renderDocumentFrame}
            renderMermaid={renderMermaid}
            renderExpandedImage={renderExpandedImage}
            {...(props.onActivateTableCell
              ? { onActivateTableCell: props.onActivateTableCell }
              : {})}
          />
          {props.activeWriter && (
            <ActiveWriterVeil
              active
              writer={props.activeWriter}
              editSummary={previewRecap.recap?.summary}
              {...(props.onStopWriter
                ? { onStopWriter: () => props.onStopWriter!(props.activeWriter!) }
                : {})}
              {...(takeOverPreview ? { onTakeover: takeOverPreview } : {})}
              {...(props.canEdit && !takeOverPreview
                ? { onUnlockEditing: props.onEnterEditMode }
                : {})}
            />
          )}
          {!props.activeWriter && previewRecap.recap && (
            <WriterEditRecap
              writer={previewRecap.recap.writer}
              summary={previewRecap.recap.summary}
              comparing={previewRecap.comparing}
              onToggleCompare={previewRecap.toggleCompare}
              onDismiss={previewRecap.dismiss}
            />
          )}
        </div>
      ) : null}
      {!props.isEditing &&
      !props.activeWriter &&
      previewRecap.comparing &&
      previewRecap.recap &&
      props.selectedPath !== null ? (
        <section
          aria-label={gt("Changes by {name}", { name: previewRecap.recap.writer.name })}
          data-slot="writer-recap-diff"
        >
          <pre data-slot="draft-proposal-patch">
            {buildFileEditSummaryPatch(props.selectedPath, previewRecap.recap.summary)}
          </pre>
        </section>
      ) : null}
      {!unavailable &&
      (props.isEditing || props.retainEditor) &&
      props.selectedPath !== null &&
      props.environmentId &&
      props.cwd ? (
        <div
          hidden={!props.isEditing}
          data-slot={props.isEditing ? "file-explorer-preview-shell" : undefined}
          data-mode="editor"
        >
          <ProjectFileEditor
            refreshRevision={props.reloadToken ?? 0}
            embedded
            environmentId={props.environmentId}
            projectId={props.projectId ?? null}
            cwd={props.cwd}
            relativePath={props.selectedPath}
            {...(props.editorIo ? { io: props.editorIo } : {})}
            {...(props.activeWriter !== undefined ? { activeWriter: props.activeWriter } : {})}
            {...(props.activeWriterId !== undefined
              ? { activeWriterId: props.activeWriterId }
              : {})}
            {...(props.onStopWriter ? { onStopWriter: props.onStopWriter } : {})}
            {...(props.onTakeover ? { onTakeover: props.onTakeover } : {})}
            {...(props.draftProposal ? { draftProposal: props.draftProposal } : {})}
            {...(props.onReviewDraft ? { onReviewDraft: props.onReviewDraft } : {})}
            {...(props.initialTableCell ? { initialTableCell: props.initialTableCell } : {})}
            {...(props.onReferenceInChat
              ? {
                  onReferenceInChat: (citation) =>
                    props.onReferenceInChat!(buildReferencePayloadFromCitation(citation)),
                }
              : {})}
          />
        </div>
      ) : null}
    </div>
  );
}

import { fileLinkLabel } from "@exodus/shared/fileLinks";
import { mediaMimeTypeFromExtension } from "@exodus/shared/mediaPreview";
import { isHostPath } from "@exodus/shared/path";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { ScopedThreadRef } from "@exodus/contracts/host";
import { formatFilePathForClipboard } from "@exodus/client-runtime/content";
import { memo, use, useState, type MouseEvent as ReactMouseEvent } from "react";
import { useGT } from "gt-react";

import {
  shouldOpenMarkdownFileLinkInEditor,
  type MarkdownFileLinkMeta,
} from "~/domains/conversation/markdown/syntax/markdown-links";
import { cn } from "~/ui/cn";
import { FileText, Folder } from "~/ui/icons";
import { stackedThreadToast, toastManager } from "~/ui/layout/toast";
import { Menu, MenuItem, MenuPopup } from "~/ui/overlays/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";

import { reportMarkdownActionFailure } from "../pipeline/markdownActionFailure";
import { useSharedTooltip, withSharedTooltip } from "../sharedTooltip";
import {
  MarkdownHostContext,
  type MarkdownHostActionResult,
} from "../pipeline/markdownHostContext";
import {
  hasMarkdownFilePrimaryAction,
  markdownFileCopyMenuItems,
  shouldUseMarkdownFileBrowserPrimaryAction,
} from "./MarkdownFileLink.logic";

interface MarkdownFileLinkProps {
  environmentId: EnvironmentId | null;
  cwd?: string | undefined;
  href: string;
  targetPath: string;
  iconPath: string;
  isAppBundle?: boolean;
  workspaceRelativePath: string | null;
  panelPath: string | null;
  line?: number | undefined;
  label: string;
  copyMarkdown: string;
  theme: "light" | "dark";
  threadRef?: ScopedThreadRef | undefined;
  onOpen?: (() => Promise<MarkdownHostActionResult | void>) | undefined;
  onOpenInPanel?: ((panelPath: string, line: number | undefined) => void) | undefined;
  resolveDragPath: () => Promise<string>;
  resolveCopyPaths: () => Promise<{
    readonly relativePath: string | null;
    readonly fullPath: string;
  }>;
  openInEditorMenuLabel: string;
  onOpenInBrowser?: (() => Promise<MarkdownHostActionResult | void>) | undefined;
  onOpenMedia?: (() => void) | undefined;
  onReveal?: (() => Promise<MarkdownHostActionResult | void>) | undefined;
  revealLabel?: string | undefined;
}

// oxlint-disable-next-line shadcn/no-unknown-classes -- semantic hook styled in markdown.css and queried by markdown-clipboard.ts
const MARKDOWN_FILE_LINK_CLASS_NAME = "chat-markdown-file-link";

function isInterruptedResult(result: MarkdownHostActionResult | void): boolean {
  return (
    typeof result === "object" &&
    result !== null &&
    result._tag === "Failure" &&
    typeof result.cause === "object" &&
    result.cause !== null &&
    "_tag" in result.cause &&
    (result.cause as { _tag?: string })._tag === "Interrupt"
  );
}

function failureMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof (error as { message?: unknown }).message === "string"
  ) {
    return (error as { message: string }).message;
  }
  return fallback;
}

export const MarkdownFileLink = memo(function MarkdownFileLink({
  environmentId,
  cwd,
  href,
  targetPath,
  iconPath,
  isAppBundle = false,
  workspaceRelativePath,
  panelPath,
  line,
  label,
  copyMarkdown,
  threadRef,
  onOpen,
  onOpenInPanel,
  openInEditorMenuLabel,
  onOpenInBrowser,
  onOpenMedia,
  onReveal,
  revealLabel,
  resolveCopyPaths,
}: MarkdownFileLinkProps) {
  const gt = useGT();
  const host = use(MarkdownHostContext);
  const [menuAnchor, setMenuAnchor] = useState<{
    readonly getBoundingClientRect: () => DOMRect;
  } | null>(null);

  const tooltipContent = () =>
    host?.renderFileTooltip ? (
      host.renderFileTooltip({ path: iconPath, label: targetPath, environmentId, cwd })
    ) : (
      <span>{targetPath}</span>
    );
  const sharedTooltip = useSharedTooltip({
    render: tooltipContent,
    contentKey: `${iconPath}\u0000${targetPath}\u0000${environmentId ?? ""}\u0000${cwd ?? ""}`,
    side: "top",
    variant: "code",
  });

  const runAction = (
    action: (() => Promise<MarkdownHostActionResult | void>) | undefined,
    operation: string,
    title: string,
  ) => {
    if (!action) return;
    void (async () => {
      try {
        const result = await action();
        if (!result || result._tag === "Success" || isInterruptedResult(result)) return;
        reportMarkdownActionFailure({ operation, target: targetPath }, result.cause);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title,
            description: failureMessage(result.cause, gt("An error occurred.")),
          }),
        );
      } catch (cause) {
        reportMarkdownActionFailure({ operation, target: targetPath }, cause);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title,
            description: failureMessage(cause, gt("An error occurred.")),
          }),
        );
      }
    })();
  };

  const handleOpenInEditor = () =>
    runAction(onOpen, "open-file-in-editor", gt("Unable to open file"));

  const handleOpenInFilePreview = () => {
    if (threadRef && panelPath && onOpenInPanel) {
      onOpenInPanel(panelPath, line);
      return;
    }
    if (onOpenMedia) {
      onOpenMedia();
      return;
    }
    handleOpenInEditor();
  };

  const handleOpenInBrowser = () =>
    runAction(onOpenInBrowser, "open-file-in-browser", gt("Unable to open file in browser"));

  const handleRevealInFileManager = () =>
    runAction(onReveal, "reveal-file-in-file-manager", gt("Unable to reveal file"));

  const handleCopy = (resolveValue: () => Promise<string>, title: string) => {
    const failureTitle =
      title === "Relative path"
        ? gt("Failed to copy relative path")
        : gt("Failed to copy full path");
    if (typeof window === "undefined" || !navigator.clipboard?.writeText) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: failureTitle,
          description: gt("Clipboard API unavailable."),
        }),
      );
      return;
    }

    const value = resolveValue().then((text) => formatFilePathForClipboard(text, targetPath));
    // Start the write before workspace lookup finishes so Safari retains the user gesture.
    const write =
      typeof navigator.clipboard.write === "function" && typeof ClipboardItem !== "undefined"
        ? navigator.clipboard.write([
            new ClipboardItem({
              "text/plain": value.then((text) => new Blob([text], { type: "text/plain" })),
            }),
          ])
        : value.then((text) => navigator.clipboard.writeText(text));
    void Promise.all([write, value]).catch((error) => {
      reportMarkdownActionFailure(
        { operation: "copy-file-path", target: targetPath, copyTarget: title },
        error,
      );
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: failureTitle,
          description: error instanceof Error ? error.message : gt("An error occurred."),
        }),
      );
    });
  };

  const handleContextMenu = (event: ReactMouseEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const isKeyboardTrigger =
      (event.clientX === 0 && event.clientY === 0) ||
      (event.type === "click" ? event.nativeEvent.detail === 0 : event.nativeEvent.button === -1);
    const position = isKeyboardTrigger
      ? (() => {
          const bounds = event.currentTarget.getBoundingClientRect();
          return { x: bounds.left, y: bounds.bottom };
        })()
      : { x: event.clientX, y: event.clientY };

    setMenuAnchor({
      getBoundingClientRect: () => new DOMRect(position.x, position.y, 0, 0),
    });
  };

  const canOpenInEditor = onOpen !== undefined;
  const canOpenInBrowser = onOpenInBrowser !== undefined;
  const canOpenInPanel =
    threadRef !== undefined && Boolean(panelPath) && onOpenInPanel !== undefined;
  const hasPrimaryAction = hasMarkdownFilePrimaryAction({
    canOpenInEditor,
    canOpenInBrowser,
    canOpenInPanel,
    canOpenMedia: onOpenMedia !== undefined,
  });
  const useBrowserPrimaryAction = shouldUseMarkdownFileBrowserPrimaryAction({
    canOpenInEditor,
    canOpenInBrowser,
    canOpenInPanel,
  });

  const handlePrimaryClick = (event: ReactMouseEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (onOpen && shouldOpenMarkdownFileLinkInEditor(event)) {
      handleOpenInEditor();
      return;
    }
    if (useBrowserPrimaryAction) {
      handleOpenInBrowser();
      return;
    }
    handleOpenInFilePreview();
  };

  const chipContent = (
    <>
      {isAppBundle ? (
        <Folder className="size-3.5 shrink-0 text-(color:--ex-text-muted)" aria-hidden />
      ) : (
        <FileText className="size-3.5 shrink-0 text-(color:--ex-text-muted)" aria-hidden />
      )}
      <span className="truncate">{label}</span>
    </>
  );

  const chip = hasPrimaryAction ? (
    <a
      href={href}
      dir="ltr"
      className={cn(
        MARKDOWN_FILE_LINK_CLASS_NAME,
        "inline-flex max-w-full items-center gap-1 rounded-(--ex-radius-control) border border-(--ex-border) bg-(--ex-surface-subtle) px-1.5 py-0.5 align-baseline text-xs text-(color:--ex-text) no-underline",
      )}
      data-slot="context-chip-label"
      data-markdown-copy={copyMarkdown}
      onClick={handlePrimaryClick}
      onContextMenu={handleContextMenu}
    >
      {chipContent}
    </a>
  ) : (
    <button
      type="button"
      dir="ltr"
      aria-label={gt("File options for {label}", { label })}
      aria-haspopup="menu"
      aria-expanded={menuAnchor !== null}
      className={cn(
        MARKDOWN_FILE_LINK_CLASS_NAME,
        "inline-flex max-w-full select-text items-center gap-1 rounded-(--ex-radius-control) border border-(--ex-border) bg-(--ex-surface-subtle) px-1.5 py-0.5 align-baseline text-xs text-(color:--ex-text)",
      )}
      data-slot="context-chip-label"
      data-markdown-copy={copyMarkdown}
      onClick={handleContextMenu}
      onContextMenu={handleContextMenu}
    >
      {chipContent}
    </button>
  );

  const copyItems = markdownFileCopyMenuItems({ targetPath, workspaceRelativePath });
  const optionsMenu =
    menuAnchor !== null ? (
      <Menu
        open
        onOpenChange={(open) => {
          if (!open) setMenuAnchor(null);
        }}
      >
        <MenuPopup anchor={menuAnchor} align="start" side="bottom">
          {canOpenInPanel ? (
            <MenuItem onClick={handleOpenInFilePreview}>{gt("Open in file panel")}</MenuItem>
          ) : null}
          {onOpenMedia ? (
            <MenuItem onClick={() => onOpenMedia()}>{gt("Preview media")}</MenuItem>
          ) : null}
          {canOpenInEditor ? (
            <MenuItem onClick={handleOpenInEditor}>
              {openInEditorMenuLabel || gt("Open in editor")}
            </MenuItem>
          ) : null}
          {canOpenInBrowser ? (
            <MenuItem onClick={handleOpenInBrowser}>{gt("Open in browser")}</MenuItem>
          ) : null}
          {onReveal ? (
            <MenuItem onClick={handleRevealInFileManager}>
              {revealLabel ?? gt("Reveal in file manager")}
            </MenuItem>
          ) : null}
          {copyItems.map((item) => (
            <MenuItem
              key={item.id}
              onClick={() =>
                handleCopy(async () => {
                  const resolved = await resolveCopyPaths();
                  return item.id === "copy-relative"
                    ? (resolved.relativePath ?? item.value)
                    : resolved.fullPath;
                }, item.title)
              }
            >
              {item.label}
            </MenuItem>
          ))}
        </MenuPopup>
      </Menu>
    ) : null;

  if (sharedTooltip) {
    return (
      <>
        {withSharedTooltip(chip, sharedTooltip)}
        {optionsMenu}
      </>
    );
  }

  return (
    <>
      <Tooltip open={menuAnchor !== null ? false : undefined}>
        <TooltipTrigger render={chip} />
        <TooltipPopup side="top" variant="code">
          {tooltipContent()}
        </TooltipPopup>
      </Tooltip>
      {optionsMenu}
    </>
  );
}, areMarkdownFileLinkPropsEqual);

function areMarkdownFileLinkPropsEqual(
  previous: Readonly<MarkdownFileLinkProps>,
  next: Readonly<MarkdownFileLinkProps>,
): boolean {
  return (
    previous.href === next.href &&
    previous.targetPath === next.targetPath &&
    previous.iconPath === next.iconPath &&
    previous.environmentId === next.environmentId &&
    previous.workspaceRelativePath === next.workspaceRelativePath &&
    previous.panelPath === next.panelPath &&
    previous.line === next.line &&
    previous.label === next.label &&
    previous.copyMarkdown === next.copyMarkdown &&
    previous.theme === next.theme &&
    previous.threadRef === next.threadRef &&
    previous.isAppBundle === next.isAppBundle &&
    previous.onOpen === next.onOpen &&
    previous.onOpenInPanel === next.onOpenInPanel &&
    previous.openInEditorMenuLabel === next.openInEditorMenuLabel &&
    previous.onOpenInBrowser === next.onOpenInBrowser &&
    previous.onOpenMedia === next.onOpenMedia &&
    previous.onReveal === next.onReveal &&
    previous.resolveCopyPaths === next.resolveCopyPaths &&
    previous.resolveDragPath === next.resolveDragPath &&
    previous.revealLabel === next.revealLabel
  );
}

export function MarkdownFileLinkChip({
  fileLinkMeta,
  copyMarkdown,
  mediaSource,
  cwd,
  agentDirectories,
  threadRef,
  environmentId,
  theme,
  fileLinkParentSuffixByPath,
  openMarkdownMedia,
}: {
  readonly fileLinkMeta: MarkdownFileLinkMeta;
  readonly copyMarkdown: string;
  readonly mediaSource?: string | undefined;
  readonly cwd: string | undefined;
  readonly agentDirectories?: (() => ReadonlyArray<string>) | undefined;
  readonly imageBaseDir?: string | undefined;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly environmentId: EnvironmentId | null;
  readonly theme: "light" | "dark";
  readonly fileLinkParentSuffixByPath: ReadonlyMap<string, string>;
  readonly openMarkdownMedia: (source: string, resolvedFilePath?: string) => void;
}) {
  const host = use(MarkdownHostContext);
  const mediaPath = mediaSource ?? fileLinkMeta.filePath;
  const canPreviewMedia =
    mediaMimeTypeFromExtension(
      fileLinkMeta.basename.slice(fileLinkMeta.basename.lastIndexOf(".")),
    ) !== null;
  const isAppBundle = host?.isAppBundlePath?.(fileLinkMeta.filePath, environmentId) ?? false;
  const iconPath = fileLinkMeta.filePath;
  const panelPath =
    fileLinkMeta.workspaceRelativePath ??
    (!canPreviewMedia && isHostPath(fileLinkMeta.filePath) ? fileLinkMeta.filePath : null);
  const actions = host?.resolveFileLinkActions?.({
    meta: fileLinkMeta,
    cwd,
    agentDirectories,
    threadRef,
    environmentId,
    mediaPath,
    openMarkdownMedia,
  });

  return (
    <MarkdownFileLink
      environmentId={environmentId}
      cwd={cwd}
      href={fileLinkMeta.targetPath}
      targetPath={fileLinkMeta.targetPath}
      iconPath={iconPath}
      isAppBundle={isAppBundle}
      workspaceRelativePath={fileLinkMeta.workspaceRelativePath}
      panelPath={isAppBundle ? null : panelPath}
      line={fileLinkMeta.line}
      label={fileLinkLabel(
        {
          path: fileLinkMeta.filePath,
          ...(fileLinkMeta.line !== undefined ? { line: fileLinkMeta.line } : {}),
          ...(fileLinkMeta.column !== undefined ? { column: fileLinkMeta.column } : {}),
          ...(fileLinkMeta.endLine !== undefined ? { endLine: fileLinkMeta.endLine } : {}),
        },
        fileLinkParentSuffixByPath,
      )}
      copyMarkdown={copyMarkdown}
      theme={theme}
      threadRef={threadRef}
      onOpen={actions?.onOpen}
      resolveDragPath={actions?.resolveDragPath ?? (async () => fileLinkMeta.targetPath)}
      resolveCopyPaths={
        actions?.resolveCopyPaths ??
        (async () => ({
          relativePath: fileLinkMeta.workspaceRelativePath,
          fullPath: fileLinkMeta.filePath,
        }))
      }
      onOpenInPanel={
        actions?.onOpenInPanel
          ? (path, targetLine) => actions.onOpenInPanel?.(path, targetLine)
          : undefined
      }
      onOpenMedia={actions?.onOpenMedia}
      openInEditorMenuLabel={actions?.openInEditorMenuLabel ?? ""}
      onReveal={actions?.onReveal}
      revealLabel={actions?.revealLabel}
      onOpenInBrowser={actions?.onOpenInBrowser}
    />
  );
}

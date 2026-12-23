import { thrownErrorMessage } from "@exodus/client-runtime/host/diagnostics";
import { scopeProjectRef } from "@exodus/client-runtime/protocol/identity";
import { sourceControlClients } from "@exodus/client-runtime/workspace/source-control/forge/clients";
import type { KeybindingShortcut } from "@exodus/contracts/content";
import type { ScopedThreadRef } from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { FileResourceRef } from "@exodus/contracts/protocol/resource-ref";
import type { HtmlRenderShortcut } from "@exodus/shared/htmlRender";
import { isMacPlatform } from "@exodus/shared/keybindings";
import { mediaMimeTypeFromExtension } from "@exodus/shared/mediaPreview";
import { isHostPath } from "@exodus/shared/path";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import { lazy, Suspense, type ComponentProps, type CSSProperties, type ReactNode } from "react";

import { useAssetUrlRefresh, useAssetUrlState } from "~/assets/assetUrls";
import { CodeDisplayContext } from "~/ui/code/CodeDisplayContext";
import {
  HTML_RENDER_SHORTCUT_COMMANDS,
  HtmlRenderHostContext,
  type HtmlRenderHostValue,
} from "~/domains/conversation/html-frame/BrowserDocumentFrame";
import {
  ChatMarkdownImage,
  ChatMarkdownVideo,
} from "~/domains/conversation/markdown/blocks/ChatMarkdownMedia";
import {
  MarkdownHostContext,
  type ConversationAssetResource,
  type MarkdownHostValue,
} from "~/domains/conversation/markdown/pipeline/markdownHostContext";
import type {
  ConversationImagePreview,
  ConversationMediaActionSource,
} from "~/domains/conversation/markdown/pipeline/markdownImageGallery";
import { useTheme } from "~/appearance/useTheme";
import { shortcutConflictKey } from "~/shortcuts/keybindings";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useOpenWorkspaceHistory } from "~/shell/workspace/historyWorkspaceNavigation";
import { defaultSpaceStore } from "~/space/spaceStore";
import { readPrimaryEnvironmentId } from "~/environments/environments";
import { exodusStreams } from "~/environments/exodus";
import { environmentProjects } from "~/environments/workspace/projects";
import { primaryServerKeybindingsAtom } from "~/environments/server";
import { useClientSettings } from "~/environments/settings/clientSettings";
import { environmentSnapshotAtom } from "~/environments/shell";
import { sourceControlIcon } from "~/ui/brand/sourceControlPresentation";
import { resolveDiffThemeName } from "~/ui/code/diffThemeNames";
import { Spinner } from "~/ui/layout/spinner";
import { toastManager } from "~/ui/layout/toast";
import { TooltipProvider } from "~/ui/overlays/tooltip";
import { useHtmlRenderTheme } from "./useHtmlRenderTheme";
import { isDesktopPlatform } from "~/platform/platformBridge";

const decodeFileResourceRef = Schema.decodeUnknownOption(FileResourceRef);
const LazyPdfViewer = lazy(() => import("~/domains/files/preview-core/documents/pdf/PdfViewer"));

function normalizeProjectRelativePath(rawPath: string, workspaceRoot: string | undefined): string {
  const slashPath = rawPath.trim().replaceAll("\\", "/");
  if (workspaceRoot) {
    const normalizedRoot = workspaceRoot.replaceAll("\\", "/").replace(/\/+$/, "");
    if (normalizedRoot.length > 0 && slashPath.startsWith(`${normalizedRoot}/`)) {
      return slashPath.slice(normalizedRoot.length + 1);
    }
  }
  return slashPath.replace(/^(?:\.\/)+/, "").replace(/^\/+/, "");
}

function resolveFileResourceRefForThread(
  path: string,
  threadRef: ScopedThreadRef,
  cwd?: string,
  line?: number,
): FileResourceRef | null {
  const thread =
    appAtomRegistry
      .get(environmentSnapshotAtom(threadRef.environmentId))
      ?.threads.find((entry) => entry.id === threadRef.threadId) ?? null;
  if (thread === null || thread.projectId === null) return null;
  const project = appAtomRegistry.get(
    environmentProjects.projectAtom(scopeProjectRef(threadRef.environmentId, thread.projectId)),
  );
  // Project-less (scratch) sessions have no user project workspace; keep them out of workspace file opening.
  if (project === null || project.isScratch === true) return null;
  const candidatePath = normalizeProjectRelativePath(path, project?.workspaceRoot ?? cwd);
  const decoded = decodeFileResourceRef({
    kind: "file",
    projectId: thread.projectId,
    path: candidatePath,
    ...(line !== undefined && Number.isInteger(line) && line > 0 ? { revealLine: line } : {}),
  });
  return Option.isSome(decoded) ? decoded.value : null;
}

function openMediaFileInSpace(path: string, threadRef: ScopedThreadRef): void {
  const ref = resolveFileResourceRefForThread(path, threadRef);
  if (ref !== null) {
    defaultSpaceStore.openResourceInTemporaryLayer(ref);
  }
}

function EnvironmentAssetMedia(props: {
  readonly environmentId: EnvironmentId;
  readonly resource: ConversationAssetResource;
  readonly kind?: "image" | "video" | undefined;
  readonly alt: string;
  readonly copyMarkdown?: string | undefined;
  readonly srcFragment?: string | undefined;
  readonly standalone?: boolean | undefined;
  readonly maxHeightRem?: number | undefined;
  readonly style?: CSSProperties | undefined;
  readonly className?: string | undefined;
  readonly imageProps?:
    | Omit<ComponentProps<"img">, "src" | "alt" | "className" | "style">
    | undefined;
  readonly originalUrl?: string | undefined;
  readonly framed?: boolean | undefined;
  readonly fallbackSrc?: string | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly workspaceMutationId?: string | null | undefined;
  readonly onImageExpand?: ((preview: ConversationImagePreview) => void) | undefined;
}) {
  const gt = useGT();
  const { resource } = props;
  const assetUrl = useAssetUrlState(
    props.environmentId,
    resource,
    props.workspaceMutationId !== undefined &&
      props.kind !== "video" &&
      (resource._tag === "media-file" || resource._tag === "workspace-file")
      ? props.workspaceMutationId
      : undefined,
  );
  const refreshAssetUrl = useAssetUrlRefresh(props.environmentId, resource);
  const fallbackSrc = assetUrl._tag === "Failure" ? props.fallbackSrc : undefined;
  const missingFileAccess =
    assetUrl._tag === "Failure" &&
    assetUrl.reason === "missing-file-access" &&
    fallbackSrc === undefined;
  const unavailableDetail = missingFileAccess
    ? gt("This connection cannot read host files. Pair again with a new link to view it.")
    : undefined;
  const src =
    assetUrl._tag === "Success" ? assetUrl.url + (props.srcFragment ?? "") : (fallbackSrc ?? null);
  const actionsSource: ConversationMediaActionSource = {
    kind: props.kind === "video" ? "video" : "image",
    name: props.alt,
    src,
    ...(props.workspaceRoot !== undefined && "path" in resource
      ? { reference: { kind: "file" as const, path: resource.path } }
      : {}),
    asset: { environmentId: props.environmentId, resource },
  };

  if (props.kind === "video") {
    return (
      <ChatMarkdownVideo
        src={src}
        sourceFailed={assetUrl._tag === "Failure" && fallbackSrc === undefined}
        unavailableDetail={unavailableDetail}
        alt={props.alt}
        copyMarkdown={props.copyMarkdown}
        originalUrl={props.originalUrl}
        style={props.style}
        mediaIdentity={JSON.stringify([props.environmentId, props.resource, props.srcFragment])}
        onRetry={missingFileAccess ? undefined : refreshAssetUrl}
        actionsSource={actionsSource}
      />
    );
  }

  const imageStyle =
    props.maxHeightRem === undefined
      ? props.style
      : { ...props.style, maxHeight: `${props.maxHeightRem}rem` };

  return (
    <ChatMarkdownImage
      key={JSON.stringify([props.environmentId, props.resource, props.srcFragment])}
      src={src}
      sourceFailed={assetUrl._tag === "Failure" && fallbackSrc === undefined}
      unavailableDetail={unavailableDetail}
      alt={props.alt}
      copyMarkdown={props.copyMarkdown}
      standalone={props.standalone ?? false}
      className={props.className}
      style={imageStyle}
      imageProps={props.imageProps}
      actionsSource={actionsSource}
      originalUrl={props.originalUrl}
      onImageExpand={props.onImageExpand}
    />
  );
}

export function EnvironmentMarkdownProvider({ children }: { readonly children: ReactNode }) {
  const gt = useGT();
  const m = useMessages();
  const openHistory = useOpenWorkspaceHistory();
  const { resolvedTheme } = useTheme();
  const mathEnabled = useClientSettings((settings) => settings.mathRenderingEnabled);
  const codeDisplay = useClientSettings(({ wordWrap, diffLayout, diffColorScheme }) => ({
    wordWrap,
    diffLayout,
    diffColorScheme,
  }));
  const htmlTheme = useHtmlRenderTheme();
  const serverKeybindings = useAtomValue(primaryServerKeybindingsAtom);
  const mac = isMacPlatform(navigator.platform);
  const resolveShortcut = (shortcut: KeybindingShortcut): HtmlRenderShortcut => ({
    key: shortcut.key,
    metaKey: shortcut.metaKey || (shortcut.modKey && mac),
    ctrlKey: shortcut.ctrlKey || (shortcut.modKey && !mac),
    shiftKey: shortcut.shiftKey,
    altKey: shortcut.altKey,
  });
  const blockedShortcuts: ReadonlyArray<HtmlRenderShortcut> = serverKeybindings
    .filter((binding) => !HTML_RENDER_SHORTCUT_COMMANDS.has(binding.command))
    .map((binding) => resolveShortcut(binding.shortcut));
  const shortcutsByKey = new Map<string, HtmlRenderShortcut>();
  for (const { command, shortcut } of serverKeybindings) {
    if (
      HTML_RENDER_SHORTCUT_COMMANDS.has(command) &&
      (shortcut.metaKey || shortcut.ctrlKey || shortcut.modKey)
    ) {
      shortcutsByKey.set(shortcutConflictKey(shortcut), resolveShortcut(shortcut));
    }
  }
  const shortcuts: ReadonlyArray<HtmlRenderShortcut> = [...shortcutsByKey.values()];

  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const markdownHost: MarkdownHostValue = {
    historyHourCycle:
      timestampFormat === "12-hour" ? "h12" : timestampFormat === "24-hour" ? "h23" : undefined,
    theme: resolvedTheme,
    diffThemeName: resolveDiffThemeName(resolvedTheme),
    mathEnabled,
    defaultCodeWrap: codeDisplay.wordWrap,
    onOpenHistoryLink: (target) => {
      const environmentId = readPrimaryEnvironmentId();
      const projection =
        environmentId === null
          ? null
          : appAtomRegistry.get(exodusStreams.domainProjection({ environmentId, input: {} }));
      openHistory({
        target,
        intent: "source-link",
        environmentId,
        domainState: projection?._tag === "Success" ? projection.value : undefined,
      });
    },
    renderAssetMedia: (props) => <EnvironmentAssetMedia {...props} />,
    renderExternalHostIcon: (host, className) => {
      const definition = sourceControlClients.findByPublicDomain(host);
      if (definition === undefined) return null;
      const Icon = sourceControlIcon(definition);
      return <Icon className={className} />;
    },
    formatMediaUnavailableError: (error, environmentId) => {
      if (environmentId === null) {
        return undefined;
      }
      return thrownErrorMessage(error, m) ?? undefined;
    },
    openMediaFile: openMediaFileInSpace,
    resolveFileLinkActions: ({ meta, cwd, threadRef, mediaPath, openMarkdownMedia }) => {
      const extIndex = meta.basename.lastIndexOf(".");
      const canPreviewMedia =
        extIndex >= 0 && mediaMimeTypeFromExtension(meta.basename.slice(extIndex)) !== null;
      const panelCandidate = meta.workspaceRelativePath ?? meta.filePath;
      const canOpenInPanel =
        threadRef !== undefined &&
        resolveFileResourceRefForThread(panelCandidate, threadRef, cwd, meta.line) !== null;
      return {
        openInEditorMenuLabel: gt("Open in file panel"),
        ...(canOpenInPanel
          ? {
              onOpenInPanel: (panelPath, line) => {
                const ref = resolveFileResourceRefForThread(panelPath, threadRef, cwd, line);
                if (ref !== null) {
                  defaultSpaceStore.openResourceInTemporaryLayer(ref);
                }
              },
            }
          : {}),
        ...(canPreviewMedia && (cwd !== undefined || isHostPath(mediaPath))
          ? {
              onOpenMedia: () => openMarkdownMedia(mediaPath, meta.filePath),
            }
          : {}),
        resolveDragPath: async () => meta.filePath,
        resolveCopyPaths: async () => ({
          relativePath: meta.workspaceRelativePath,
          fullPath: meta.filePath,
        }),
      };
    },
  };

  const htmlHost: HtmlRenderHostValue = {
    onNotify: toastManager.add,
    theme: htmlTheme,
    shortcuts,
    blockedShortcuts,
    isElectron: isDesktopPlatform(),
    pdfLoadingFallback: <Spinner size="sm" tone="muted" />,
    renderPdf: (pdfProps) => (
      <Suspense
        fallback={
          <div className="flex flex-1 items-center justify-center p-4">
            <Spinner size="sm" tone="muted" />
          </div>
        }
      >
        <LazyPdfViewer
          src={pdfProps.src}
          title={pdfProps.title}
          positionKey={pdfProps.positionKey}
          {...(pdfProps.initialView === undefined ? {} : { initialView: pdfProps.initialView })}
          {...(pdfProps.onViewChange === undefined ? {} : { onViewChange: pdfProps.onViewChange })}
          {...(pdfProps.actions === undefined ? {} : { actions: pdfProps.actions })}
        />
      </Suspense>
    ),
  };

  return (
    <TooltipProvider>
      <MarkdownHostContext value={markdownHost}>
        <HtmlRenderHostContext value={htmlHost}>
          <CodeDisplayContext value={codeDisplay}>{children}</CodeDisplayContext>
        </HtmlRenderHostContext>
      </MarkdownHostContext>
    </TooltipProvider>
  );
}

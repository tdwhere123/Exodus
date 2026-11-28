import { toastManager } from "~/components/ui/toast";
import { collectComposerModelMentions } from "@exodus/client-runtime/conversation";
import { thrownErrorMessage } from "@exodus/client-runtime/host/diagnostics";
import type { KeybindingShortcut } from "@exodus/contracts/content";
import { matchInlineSkills } from "@exodus/shared/inlineSkills";
import type { HtmlRenderShortcut } from "@exodus/shared/htmlRender";
import { isMacPlatform } from "@exodus/shared/keybindings";
import { sourceControlClients } from "@exodus/client-runtime/workspace/source-control";
import type { ScopedThreadRef } from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react";
import {
  cloneElement,
  isValidElement,
  lazy,
  Suspense,
  type ComponentProps,
  type CSSProperties,
  type ReactNode,
} from "react";

import { useAssetUrlRefresh, useAssetUrlState } from "~/assets/assetUrls";
import { AssistantCitationEmbed } from "~/components/chat/AssistantCitationChip";
import { ExpandedImageDialog } from "~/components/chat/ExpandedImageDialog";
import {
  resolveMarkdownMediaPreview,
  type ExpandedImagePreview,
} from "~/components/chat/ExpandedImagePreview";
import { MermaidDiagram } from "~/components/chat/MermaidDiagram";
import { PierreEntryIcon } from "~/components/chat/PierreEntryIcon";
import { renderSkillInlineMarkdownChildren } from "~/components/chat/SkillInlineText";
import { InlineAudioPreview } from "~/components/files/InlineAudioPreview";
import { FileSurfaceLoading } from "~/components/files/fileSurfaceChrome";
import { MediaActions, type MediaActionSource } from "~/components/media/MediaActions";
import { MediaVideoPlayer } from "~/components/media/MediaVideoPlayer";
import { SharedTooltipProvider } from "~/components/ui/shared-tooltip";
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
import { useHtmlRenderTheme } from "~/hooks/useHtmlRenderTheme";
import { useClientSettings } from "~/hooks/useSettings";
import { useTheme } from "~/hooks/useTheme";
import { shortcutConflictKey } from "~/keybindings";
import { resolveDiffThemeName } from "~/lib/diffRendering";
import { useRightPanelStore } from "~/rightPanelStore";
import { sourceControlIcon } from "~/sourceControlPresentation";
import { assetEnvironment } from "~/state/assets";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { readPreparedConnection } from "~/state/session";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";

import {
  EnvironmentMarkdownFileChip,
  EnvironmentMarkdownFileLinkChip,
  showLegacyFileContextMenu,
} from "./EnvironmentMarkdownFileLinkChip";
import {
  EnvironmentMarkdownExternalAnchor,
  EnvironmentMarkdownThreadLink,
} from "./EnvironmentMarkdownLinks";

const PdfViewer = lazy(() => import("~/components/files/PdfViewer"));

function toMediaActionSource(
  source: ConversationMediaActionSource | undefined,
): MediaActionSource | undefined {
  return source as MediaActionSource | undefined;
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

function EnvironmentParagraphText(props: {
  readonly children: ReactNode;
  readonly skills: Parameters<typeof renderSkillInlineMarkdownChildren>[1];
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly environmentId: EnvironmentId | null;
}) {
  return renderSkillInlineMarkdownChildren(
    props.children,
    props.skills,
    props.threadRef,
    props.environmentId,
  );
}

export function EnvironmentMarkdownProvider({ children }: { readonly children: ReactNode }) {
  const m = useMessages();
  const { resolvedTheme } = useTheme();
  const mathEnabled = useClientSettings((settings) => settings.mathRenderingEnabled);
  const defaultCodeWrap = useClientSettings((settings) => settings.wordWrap);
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
  const createAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });

  const markdownHost: MarkdownHostValue = {
    theme: resolvedTheme,
    diffThemeName: resolveDiffThemeName(resolvedTheme),
    mathEnabled,
    defaultCodeWrap,
    renderFileLinkChip: (props) => <EnvironmentMarkdownFileLinkChip {...props} />,
    renderExternalAnchor: (props) => <EnvironmentMarkdownExternalAnchor {...props} />,
    renderFileChip: (props) => <EnvironmentMarkdownFileChip {...props} />,
    showFileContextMenu: showLegacyFileContextMenu,
    renderLanguageIcon: ({ pathValue, kind, theme, className }) => (
      <PierreEntryIcon
        pathValue={pathValue}
        kind={kind === "folder" ? "directory" : "file"}
        theme={theme}
        {...(className !== undefined ? { className } : {})}
      />
    ),
    renderMermaidDiagram: ({ source, onExpand }) => (
      <MermaidDiagram source={source} onExpand={onExpand} />
    ),
    renderMediaActions: ({ source, children: mediaChildren }) => {
      const actionSource = toMediaActionSource(source);
      if (!actionSource || !isValidElement(mediaChildren)) return mediaChildren;
      return (
        <MediaActions source={actionSource}>
          {cloneElement(mediaChildren as React.ReactElement)}
        </MediaActions>
      );
    },
    renderVideoPlayer: ({
      src,
      sourceFailed,
      unavailableDetail,
      label,
      originalUrl,
      style,
      copyMarkdown,
      className,
      videoClassName,
      actionsSource,
      onRetry,
    }) => (
      <MediaVideoPlayer
        src={src}
        sourceFailed={sourceFailed}
        unavailableDetail={unavailableDetail}
        label={label}
        originalUrl={originalUrl}
        style={style}
        copyMarkdown={copyMarkdown}
        className={className}
        videoClassName={videoClassName}
        actionsSource={toMediaActionSource(actionsSource)}
        onRetry={onRetry}
      />
    ),
    renderAssetMedia: (props) => <EnvironmentAssetMedia {...props} />,
    renderAudioPreview: ({ name, copyMarkdown, threadRef, filePath, directSrc }) => (
      <InlineAudioPreview
        name={name}
        copyMarkdown={copyMarkdown}
        {...(filePath && threadRef
          ? {
              environmentId: threadRef.environmentId,
              resource: {
                _tag: "media-file" as const,
                threadId: threadRef.threadId,
                path: filePath,
              },
              onOpen: () => useRightPanelStore.getState().openFile(threadRef, filePath),
            }
          : directSrc !== undefined
            ? { src: directSrc }
            : {})}
      />
    ),
    renderExpandedImageDialog: ({ preview, onClose }) => (
      <ExpandedImageDialog preview={preview as ExpandedImagePreview} onClose={onClose} />
    ),
    renderExternalHostIcon: (host, className) => {
      const definition = sourceControlClients.findByPublicDomain(host);
      if (definition === undefined) return null;
      const Icon = sourceControlIcon(definition);
      return <Icon className={className} />;
    },
    renderThreadLink: (props) => <EnvironmentMarkdownThreadLink {...props} />,
    renderCitation: ({ citation, leading, trailing }) => (
      <AssistantCitationEmbed citation={citation} leading={leading} trailing={trailing} />
    ),
    hasParagraphChip: (text, skills) =>
      !matchInlineSkills(text, skills).next().done || collectComposerModelMentions(text).length > 0,
    renderParagraphChildren: (props) => <EnvironmentParagraphText {...props} />,
    resolveMediaPreview: async ({ source, resolvedFilePath, cwd, threadRef, environmentId }) => {
      const httpBaseUrl =
        environmentId === null ? undefined : readPreparedConnection(environmentId)?.httpBaseUrl;
      const preview = await resolveMarkdownMediaPreview({
        source,
        resolvedFilePath,
        cwd,
        threadRef,
        httpBaseUrl,
        createAssetUrl,
        onOpenFile: threadRef
          ? (path) => useRightPanelStore.getState().openFile(threadRef, path)
          : undefined,
      });
      return preview as ConversationImagePreview | null;
    },
    formatMediaUnavailableError: (error, environmentId) => {
      if (environmentId === null) {
        return undefined;
      }
      return thrownErrorMessage(error, m) ?? undefined;
    },
    openMediaFile: (path, threadRef) => {
      useRightPanelStore.getState().openFile(threadRef, path);
    },
  };

  const htmlHost: HtmlRenderHostValue = {
    onNotify: toastManager.add,
    theme: htmlTheme,
    shortcuts,
    blockedShortcuts,
    isElectron: typeof window !== "undefined" && window.desktopBridge !== undefined,
    pdfLoadingFallback: <FileSurfaceLoading />,
    renderExpandedImage: ({ preview, onClose }) => (
      <ExpandedImageDialog
        preview={
          {
            images: preview.images.map((image) => ({ src: image.src, name: image.name })),
            index: preview.index,
          } satisfies ExpandedImagePreview
        }
        onClose={onClose}
      />
    ),
    renderPdf: ({ src, title, positionKey, actions }) => (
      <Suspense fallback={<FileSurfaceLoading />}>
        <PdfViewer src={src} title={title} positionKey={positionKey} actions={actions} />
      </Suspense>
    ),
  };

  return (
    <SharedTooltipProvider>
      <MarkdownHostContext value={markdownHost}>
        <HtmlRenderHostContext value={htmlHost}>{children}</HtmlRenderHostContext>
      </MarkdownHostContext>
    </SharedTooltipProvider>
  );
}

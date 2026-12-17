import type {
  AssistantCitation,
  AssetResource,
  SOURCE_CONTROL_MEDIA_ASSET,
} from "@exodus/contracts/content";
import type { HistoryLinkTarget } from "@exodus/shared/historyLinks";
import type { ThreadLink } from "@exodus/shared/threadLinks";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { ScopedThreadRef, ServerProviderSkill } from "@exodus/contracts/host";
import {
  createContext,
  type ComponentProps,
  type ComponentPropsWithoutRef,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type ReactNode,
} from "react";

import type { MarkdownFileLinkMeta } from "~/domains/conversation/markdown/syntax/markdown-links";
import type { DiffThemeName } from "~/ui/code/diffRendering";

import type {
  ConversationImagePreview,
  ConversationMediaActionSource,
} from "./markdownImageGallery";

export type MarkdownHostActionResult =
  | { readonly _tag: "Success" }
  | { readonly _tag: "Failure"; readonly cause?: unknown };

export type ConversationAssetResource = Extract<
  AssetResource,
  {
    readonly _tag:
      | "attachment"
      | "workspace-file"
      | "media-file"
      | typeof SOURCE_CONTROL_MEDIA_ASSET
      | "tool-output-image";
  }
>;

export interface MarkdownFileLinkActions {
  readonly onOpen?: (() => Promise<MarkdownHostActionResult | void>) | undefined;
  readonly onOpenInPanel?: ((panelPath: string, line: number | undefined) => void) | undefined;
  readonly onOpenInBrowser?: (() => Promise<MarkdownHostActionResult | void>) | undefined;
  readonly onOpenMedia?: (() => void) | undefined;
  readonly onReveal?: (() => Promise<MarkdownHostActionResult | void>) | undefined;
  readonly revealLabel?: string | undefined;
  readonly openInEditorMenuLabel?: string | undefined;
  readonly resolveCopyPaths?:
    | (() => Promise<{ readonly relativePath: string | null; readonly fullPath: string }>)
    | undefined;
  readonly resolveDragPath?: (() => Promise<string>) | undefined;
  readonly dragProps?: Record<string, unknown> | undefined;
}

export interface MarkdownFileLinkChipBridgeProps {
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
}

export interface MarkdownExternalAnchorBridgeProps {
  readonly href: string;
  readonly host: string;
  readonly pullRequestAutolink: string;
  readonly environmentId: EnvironmentId | null;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly pullRequestPanelRef?: ScopedThreadRef | undefined;
  readonly hasIssueTriggerHint: boolean;
  readonly renderAnchor: (handlers: {
    readonly onClick: (event: ReactMouseEvent<HTMLAnchorElement>) => void;
    readonly onContextMenu: (event: ReactMouseEvent<HTMLAnchorElement>) => void;
  }) => ReactElement<ComponentPropsWithoutRef<"a">>;
}

export const HistoryCitationOrigin = createContext<HistoryLinkTarget | undefined>(undefined);

export interface MarkdownHostValue {
  readonly historyHourCycle?: "h12" | "h23" | undefined;
  readonly onOpenHistoryLink?:
    | ((target: HistoryLinkTarget, origin?: HistoryLinkTarget) => void)
    | undefined;
  readonly readHistoryPreview?:
    | import("../../history/historyCitation").ReadHistoryPreview
    | undefined;
  readonly theme?: "light" | "dark" | undefined;
  readonly diffThemeName?: DiffThemeName | undefined;
  readonly mathEnabled?: boolean | undefined;
  readonly defaultCodeWrap?: boolean | undefined;
  readonly handleClipboardCopy?:
    | ((selection: Selection, event: ClipboardEvent) => void)
    | undefined;
  readonly renderFileLinkChip?: ((props: MarkdownFileLinkChipBridgeProps) => ReactNode) | undefined;
  readonly renderExternalAnchor?:
    | ((props: MarkdownExternalAnchorBridgeProps) => ReactNode)
    | undefined;
  readonly renderLanguageIcon?:
    | ((props: {
        readonly pathValue: string;
        readonly kind: "file" | "folder";
        readonly theme: "light" | "dark";
        readonly className?: string | undefined;
      }) => ReactNode)
    | undefined;
  readonly renderFileChip?:
    | ((props: {
        readonly environmentId: EnvironmentId | null;
        readonly href: string;
        readonly targetPath: string;
        readonly iconPath: string;
        readonly isAppBundle: boolean;
        readonly label: string;
        readonly copyMarkdown: string;
        readonly theme: "light" | "dark";
        readonly hasPrimaryAction: boolean;
        readonly resolveDragPath?: (() => Promise<string>) | undefined;
        readonly onClick: (event: ReactMouseEvent<HTMLElement>) => void;
        readonly onContextMenu: (event: ReactMouseEvent<HTMLElement>) => void;
      }) => ReactNode)
    | undefined;
  readonly renderFileTooltip?:
    | ((props: {
        readonly path: string;
        readonly label: string;
        readonly environmentId: EnvironmentId | null;
        readonly cwd?: string | undefined;
      }) => ReactNode)
    | undefined;
  readonly showFileContextMenu?:
    | ((input: {
        readonly event: ReactMouseEvent<HTMLElement>;
        readonly position: { x: number; y: number };
        readonly targetPath: string;
        readonly workspaceRelativePath: string | null;
        readonly openInEditorMenuLabel: string;
        readonly revealLabel?: string | undefined;
        readonly hasOpen: boolean;
        readonly hasOpenInBrowser: boolean;
        readonly hasOpenMedia: boolean;
        readonly hasReveal: boolean;
        readonly resolveCopyPaths: () => Promise<{
          readonly relativePath: string | null;
          readonly fullPath: string;
        }>;
        readonly onPreviewMedia: () => void;
        readonly onOpenEditor: () => void;
        readonly onOpenBrowser: () => void;
        readonly onReveal: () => void;
        readonly onCopyPath: (resolveValue: () => Promise<string>, title: string) => void;
      }) => Promise<void> | void)
    | undefined;
  readonly resolveFileLinkActions?:
    | ((input: {
        readonly meta: MarkdownFileLinkMeta;
        readonly cwd: string | undefined;
        readonly agentDirectories?: (() => ReadonlyArray<string>) | undefined;
        readonly threadRef?: ScopedThreadRef | undefined;
        readonly environmentId: EnvironmentId | null;
        readonly mediaPath: string;
        readonly openMarkdownMedia: (source: string, resolvedFilePath?: string) => void;
      }) => MarkdownFileLinkActions)
    | undefined;
  readonly resolveFileLinkMetaExtras?:
    | ((input: {
        readonly fileLinkMeta: MarkdownFileLinkMeta;
        readonly cwd: string | undefined;
        readonly imageBaseDir: string | undefined;
        readonly isAppBundle: boolean;
        readonly canPreviewMedia: boolean;
      }) => {
        readonly panelPath: string | null;
        readonly iconPath: string;
      })
    | undefined;
  readonly isAppBundlePath?:
    | ((path: string, environmentId: EnvironmentId | null) => boolean)
    | undefined;
  readonly renderMermaidDiagram?:
    | ((props: {
        readonly source: string;
        readonly theme: "light" | "dark";
        readonly onExpand: (imageUrl: string) => void;
      }) => ReactNode)
    | undefined;
  readonly renderMediaActions?:
    | ((props: {
        readonly source: ConversationMediaActionSource;
        readonly children: ReactNode;
      }) => ReactNode)
    | undefined;
  readonly renderVideoPlayer?:
    | ((props: {
        readonly src: string | null;
        readonly sourceFailed?: boolean | undefined;
        readonly unavailableDetail?: string | undefined;
        readonly label: string;
        readonly originalUrl?: string | undefined;
        readonly style?: CSSProperties | undefined;
        readonly copyMarkdown?: string | undefined;
        readonly className?: string | undefined;
        readonly videoClassName?: string | undefined;
        readonly actionsSource?: ConversationMediaActionSource | undefined;
        readonly onRetry?: (() => Promise<unknown>) | undefined;
      }) => ReactNode)
    | undefined;
  readonly renderAssetMedia?:
    | ((props: {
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
      }) => ReactNode)
    | undefined;
  readonly renderAudioPreview?:
    | ((props: {
        readonly name: string;
        readonly copyMarkdown: string;
        readonly environmentId?: EnvironmentId | undefined;
        readonly threadRef?: ScopedThreadRef | undefined;
        readonly filePath?: string | undefined;
        readonly directSrc?: string | undefined;
      }) => ReactNode)
    | undefined;
  readonly renderExpandedImageDialog?:
    | ((props: {
        readonly preview: ConversationImagePreview;
        readonly onClose: () => void;
      }) => ReactNode)
    | undefined;
  readonly renderExternalHostIcon?: ((host: string, className: string) => ReactNode) | undefined;
  readonly renderExternalLink?:
    | ((props: {
        readonly href: string;
        readonly host: string;
        readonly pullRequestAutolink: string;
        readonly link: ReactNode;
        readonly environmentId: EnvironmentId | null;
        readonly threadRef?: ScopedThreadRef | undefined;
        readonly hasIssueTriggerHint: boolean;
      }) => ReactNode | null)
    | undefined;
  readonly handleExternalLinkClick?:
    | ((input: {
        readonly event: ReactMouseEvent<HTMLAnchorElement>;
        readonly href: string;
        readonly threadRef?: ScopedThreadRef | undefined;
        readonly environmentId: EnvironmentId | null;
      }) => boolean)
    | undefined;
  readonly showExternalLinkContextMenu?:
    | ((input: {
        readonly event: ReactMouseEvent<HTMLAnchorElement>;
        readonly href: string;
        readonly host: string;
        readonly threadRef?: ScopedThreadRef | undefined;
      }) => void)
    | undefined;
  readonly renderThreadLink?:
    | ((props: {
        readonly environmentId: EnvironmentId;
        readonly threadRef?: ScopedThreadRef | undefined;
        readonly link: ThreadLink;
        readonly label: string | null;
      }) => ReactNode)
    | undefined;
  readonly renderCitation?:
    | ((props: {
        readonly citation: AssistantCitation;
        readonly leading: boolean;
        readonly trailing: boolean;
      }) => ReactNode)
    | undefined;
  readonly hasParagraphChip?:
    | ((text: string, skills: ReadonlyArray<ServerProviderSkill>) => boolean)
    | undefined;
  readonly renderParagraphChildren?:
    | ((props: {
        readonly children: ReactNode;
        readonly skills: ReadonlyArray<ServerProviderSkill>;
        readonly threadRef?: ScopedThreadRef | undefined;
        readonly environmentId: EnvironmentId | null;
      }) => ReactNode)
    | undefined;
  readonly resolveMediaPreview?:
    | ((input: {
        readonly source: string;
        readonly resolvedFilePath?: string | undefined;
        readonly cwd?: string | undefined;
        readonly threadRef?: ScopedThreadRef | undefined;
        readonly environmentId: EnvironmentId | null;
      }) => Promise<ConversationImagePreview | null>)
    | undefined;
  readonly formatMediaUnavailableError?:
    | ((error: unknown, environmentId: EnvironmentId | null) => string | undefined)
    | undefined;
  readonly openMediaFile?: ((path: string, threadRef: ScopedThreadRef) => void) | undefined;
}

/** Host capabilities injected by an enclosing shell or environment provider. */
export const MarkdownHostContext = createContext<MarkdownHostValue | null>(null);

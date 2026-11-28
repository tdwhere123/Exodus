import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthPreviewOperateScope,
} from "@exodus/contracts/access";
import type { EditorId } from "@exodus/contracts/workspace";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { scopedThreadKey } from "@exodus/client-runtime/protocol/identity";
import {
  isHostPath,
  resolveWorkspaceFilePath,
  workspaceRelativeFilePath,
} from "@exodus/shared/path";
import { fileLinkLabel, resolvePathLinkTarget } from "@exodus/shared/fileLinks";
import { mediaMimeTypeFromExtension } from "@exodus/shared/mediaPreview";
import { useAtomValue } from "@effect/atom-react";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { msg, useGT, useMessages } from "gt-react";
import { FolderIcon } from "lucide-react";
import { createContext, use, useState, type MouseEvent as ReactMouseEvent } from "react";

import { useAssetUrlState } from "~/assets/assetUrls";
import {
  BrowserPreviewUnavailableError,
  isBrowserPreviewFile,
  openFileInPreview,
} from "~/browser/openFileInPreview";
import { isPreviewAvailableFor } from "~/browser/previewRuntime";
import { ContextChip } from "~/components/ContextChip";
import { FileTagChipContent } from "~/domains/interaction/controls/FileTagChip";
import { WorkspaceEntryIcon, WorkspaceEntryTooltip } from "~/components/chat/WorkspaceEntryIcon";
import {
  revealInFileExplorerLabelForKind,
  revealInFileExplorerLabelForOs,
} from "~/components/preview/fileExplorerLabel";
import { SharedTooltipTrigger } from "~/domains/conversation/markdown/sharedTooltip";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { MarkdownFileLink } from "~/domains/conversation/markdown/blocks/MarkdownFileLink";
import {
  canUseMarkdownFileShellActions,
  markdownFileCopyMenuItems,
} from "~/domains/conversation/markdown/blocks/MarkdownFileLink.logic";
import type {
  MarkdownFileLinkChipBridgeProps,
  MarkdownHostActionResult,
} from "~/domains/conversation/markdown/pipeline/markdownHostContext";
import { openInEditorMenuLabel } from "~/editorLabels";
import {
  PreferredEditorEnvironmentRequiredError,
  useOpenInPreferredEditor,
  usePreferredEditor,
} from "~/editorPreferences";
import { m } from "~/i18n/messages";
import { readLocalApi } from "~/localApi";
import { cn } from "~/lib/utils";
import {
  needsWorkspaceBasenameLookup,
  WORKSPACE_BASENAME_LOOKUP_LIMIT,
  workspaceLinkLookupQuery,
} from "@exodus/client-runtime/workspace";
import type { MarkdownFileLinkMeta } from "~/markdown-links";
import {
  markdownFileCopyPaths,
  markdownFileEditorTarget,
  resolveMarkdownFileHostPath,
} from "~/markdownFileHostPath";
import { useRemoteOpenResolution } from "~/remoteOpen";
import { rightPanelHostRef, useRightPanelStore } from "~/rightPanelStore";
import { assetEnvironment } from "~/state/assets";
import { clientHostEnvironmentAtom } from "~/state/clientHostEnvironment";
import { readThreadShell, useProjects } from "~/state/entities";
import { filesystemEnvironment } from "~/state/filesystem";
import { previewEnvironment } from "~/state/preview";
import { projectEnvironment } from "~/state/projects";
import { serverEnvironment } from "~/state/server";
import { readEnvironmentScope, readPreparedConnection, useEnvironmentScope } from "~/state/session";
import { shellEnvironment } from "~/state/shell";
import { useAtomCommand } from "~/state/use-atom-command";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import { useNativeFileDrag } from "~/useNativeFileDrag";

const EMPTY_EDITORS: ReadonlyArray<EditorId> = [];
const FileChipCwdContext = createContext<string | undefined>(undefined);

function AppBundleIcon(props: {
  readonly environmentId: EnvironmentId | null;
  readonly path: string;
}) {
  const asset = useAssetUrlState(props.environmentId, {
    _tag: "native-app-icon",
    app: { _tag: "app-path", path: props.path },
  });
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const url = asset._tag === "Success" && asset.url !== failedUrl ? asset.url : null;
  const loaded = url !== null && loadedUrl === url;
  return (
    <span
      data-app-bundle-icon=""
      aria-hidden="true"
      className="relative me-[0.2em] inline-block size-[1em] align-[calc((1cap-1em)/2)]"
    >
      <FolderIcon className={cn("size-full text-icon-muted", loaded && "invisible")} />
      {url ? (
        <img
          src={url}
          alt=""
          className={cn("absolute inset-0 size-full object-contain", !loaded && "invisible")}
          onLoad={() => setLoadedUrl(url)}
          onError={() => {
            setFailedUrl(url);
            setLoadedUrl(null);
          }}
        />
      ) : null}
    </span>
  );
}

export async function showLegacyFileContextMenu(input: {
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
}): Promise<void> {
  const api = readLocalApi();
  if (!api) return;
  const copyItems = markdownFileCopyMenuItems({
    targetPath: input.targetPath,
    workspaceRelativePath: input.workspaceRelativePath,
  });
  const clicked = await api.contextMenu.show(
    [
      ...(input.hasOpenMedia
        ? ([{ id: "preview-media", label: m(msg("Preview media")) }] as const)
        : []),
      ...(input.hasOpen ? ([{ id: "open", label: input.openInEditorMenuLabel }] as const) : []),
      ...(input.hasOpenInBrowser
        ? ([
            {
              id: "open-in-browser",
              label: m(msg("Open in integrated browser")),
            },
          ] as const)
        : []),
      ...(input.hasReveal && input.revealLabel
        ? ([{ id: "reveal", label: input.revealLabel }] as const)
        : []),
      ...copyItems.map(({ id, label }) => ({ id, label })),
    ] as const,
    input.position,
    contextMenuSourceOf(input.event.nativeEvent),
  );
  if (clicked === "preview-media") {
    input.onPreviewMedia();
    return;
  }
  if (clicked === "open") {
    input.onOpenEditor();
    return;
  }
  if (clicked === "open-in-browser") {
    input.onOpenBrowser();
    return;
  }
  if (clicked === "reveal") {
    input.onReveal();
    return;
  }
  const copyItem = copyItems.find((item) => item.id === clicked);
  if (!copyItem) return;
  input.onCopyPath(async () => {
    const resolved = await input.resolveCopyPaths();
    return copyItem.id === "copy-relative"
      ? (resolved.relativePath ?? copyItem.value)
      : resolved.fullPath;
  }, copyItem.title);
}

export function EnvironmentMarkdownFileChip(props: {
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
}) {
  const gt = useGT();
  const cwd = use(FileChipCwdContext);
  const nativeDrag = useNativeFileDrag(
    props.environmentId,
    props.resolveDragPath ?? (async () => props.targetPath),
  );
  const chip = props.hasPrimaryAction ? (
    <ContextChip
      kind="file"
      render={
        <a
          href={props.href}
          dir="ltr"
          data-markdown-copy={props.copyMarkdown}
          onClick={props.onClick}
          onContextMenu={props.onContextMenu}
          {...nativeDrag}
        />
      }
    >
      <FileTagChipContent
        icon={
          props.isAppBundle ? (
            <AppBundleIcon environmentId={props.environmentId} path={props.iconPath} />
          ) : (
            <WorkspaceEntryIcon
              path={props.iconPath}
              environmentId={props.environmentId}
              cwd={cwd}
              theme={props.theme}
            />
          )
        }
        label={props.label}
      />
    </ContextChip>
  ) : (
    <ContextChip
      kind="file"
      render={
        <button
          type="button"
          dir="ltr"
          aria-label={gt("File options for {label}", { label: props.label })}
          aria-haspopup="menu"
          className="select-text"
          data-markdown-copy={props.copyMarkdown}
          onClick={props.onClick}
          onContextMenu={props.onContextMenu}
          {...nativeDrag}
        />
      }
    >
      <FileTagChipContent
        icon={
          props.isAppBundle ? (
            <AppBundleIcon environmentId={props.environmentId} path={props.iconPath} />
          ) : (
            <WorkspaceEntryIcon
              path={props.iconPath}
              environmentId={props.environmentId}
              cwd={cwd}
              theme={props.theme}
            />
          )
        }
        label={props.label}
      />
    </ContextChip>
  );

  return (
    <SharedTooltipTrigger
      render={chip}
      side="top"
      variant="code"
      label={
        <WorkspaceEntryTooltip
          path={props.iconPath}
          label={props.targetPath}
          environmentId={props.environmentId}
          cwd={cwd}
        />
      }
    />
  );
}

export function EnvironmentMarkdownFileLinkChip(props: MarkdownFileLinkChipBridgeProps) {
  const gt = useGT();
  const messages = useMessages();
  const {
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
  } = props;
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const isClientHost = useAtomValue(clientHostEnvironmentAtom(environmentId));
  const projects = useProjects();
  const canOperateHost = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canOperatePreview = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const remoteOpen = useRemoteOpenResolution(environmentId);
  const availableEditors = serverConfig?.availableEditors ?? EMPTY_EDITORS;
  const isMacOS = serverConfig?.environment.platform.os === "darwin";
  const revealInFileManager = serverConfig?.shellRevealInFileManager
    ? (serverConfig.shellRevealInFileManagerKind ?? serverConfig.environment.platform.os)
    : undefined;
  const revealInFileManagerLabel =
    revealInFileManager === undefined
      ? undefined
      : revealInFileManager === "finder" ||
          revealInFileManager === "file-explorer" ||
          revealInFileManager === "files"
        ? revealInFileExplorerLabelForKind(revealInFileManager, messages)
        : revealInFileExplorerLabelForOs(revealInFileManager, messages);
  const [preferredEditor] = usePreferredEditor(availableEditors);
  const preferredEditorMenuLabel = openInEditorMenuLabel(preferredEditor, messages);
  const openInPreferredEditor = useOpenInPreferredEditor(environmentId, availableEditors, cwd);
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const getFilesystemMetadata = useAtomQueryRunner(filesystemEnvironment.getMetadata, {
    reportFailure: false,
  });
  const searchProjectEntries = useAtomQueryRunner(projectEnvironment.searchEntries, {
    reportFailure: false,
  });
  const createAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });

  const canUseShellActions =
    canOperateHost &&
    canUseMarkdownFileShellActions(environmentId, remoteOpen.state.mode, remoteOpen.isResolved);

  const findWorkspaceFileMatch = async (meta: MarkdownFileLinkMeta) => {
    const workspaceRelativePath = meta.workspaceLookupPath;
    if (
      !workspaceRelativePath ||
      !cwd ||
      environmentId === null ||
      !readEnvironmentScope(environmentId, AuthFilesystemReadScope)
    ) {
      return null;
    }
    const query = workspaceLinkLookupQuery(workspaceRelativePath, cwd);
    if (query === null) return null;
    const basenameLookup = needsWorkspaceBasenameLookup(workspaceRelativePath);
    if (!basenameLookup) {
      const metadata = await getFilesystemMetadata({
        environmentId,
        input: { paths: [resolveWorkspaceFilePath(workspaceRelativePath, cwd)] },
      });
      if (metadata._tag !== "Success" || metadata.value.entries[0] !== null) return null;
    }
    const searchRoot = async (root: string) => {
      const rootQuery = workspaceLinkLookupQuery(workspaceRelativePath, root);
      if (rootQuery === null) return { root, entries: [] };
      const result = await searchProjectEntries({
        environmentId,
        input: {
          cwd: root,
          query: rootQuery,
          limit: WORKSPACE_BASENAME_LOOKUP_LIMIT,
        },
      });
      return {
        root,
        entries: result._tag === "Success" ? result.value.entries : [],
      };
    };
    const candidates = [cwd];
    for (const dir of agentDirectories?.() ?? []) {
      if (!candidates.includes(dir)) candidates.push(dir);
    }
    for (const root of candidates) {
      const { entries } = await searchRoot(root);
      const exact = entries.find((entry) => entry.path === workspaceRelativePath);
      if (exact) return exact.path;
      const bySuffix = entries.find(
        (entry) =>
          entry.path.endsWith(`/${workspaceRelativePath}`) ||
          entry.path.endsWith(`\\${workspaceRelativePath}`),
      );
      if (bySuffix) return bySuffix.path;
    }
    if (!basenameLookup) {
      const agentPaths = candidates
        .slice(1)
        .map((root) => resolveWorkspaceFilePath(workspaceRelativePath, root));
      if (agentPaths.length > 0) {
        const metadata = await getFilesystemMetadata({
          environmentId,
          input: { paths: agentPaths },
        });
        if (metadata._tag === "Success") {
          const hit = agentPaths.find((_path, index) => metadata.value.entries[index] !== null);
          if (hit) return hit;
        }
      }
    }
    return null;
  };

  const resolveHostPath = () =>
    resolveMarkdownFileHostPath({
      meta: fileLinkMeta,
      cwd,
      findWorkspaceMatch: () => findWorkspaceFileMatch(fileLinkMeta),
    });

  const openFileInPanel = (meta: MarkdownFileLinkMeta, panelPath: string, line?: number) => {
    if (!threadRef) return;
    const shell = readThreadShell(threadRef);
    const panelRoot =
      shell?.worktreePath ??
      projects.find(
        (project) => project.environmentId === environmentId && project.id === shell?.projectId,
      )?.workspaceRoot;
    const openAt = (path: string) => {
      const resolvedPath =
        cwd && panelRoot !== undefined && cwd !== panelRoot
          ? (workspaceRelativeFilePath(resolvePathLinkTarget(path, cwd), panelRoot) ??
            resolvePathLinkTarget(path, cwd))
          : path;
      useRightPanelStore.getState().openFile(threadRef, resolvedPath, line);
    };
    const panelRef = rightPanelHostRef(threadRef);
    const panelKey = scopedThreadKey(panelRef);
    const userActionRevision = useRightPanelStore.getState().markUserAction(panelRef);
    if (
      !cwd ||
      environmentId === null ||
      !readEnvironmentScope(environmentId, AuthFilesystemReadScope) ||
      workspaceLinkLookupQuery(panelPath, cwd) === null
    ) {
      openAt(panelPath);
      return;
    }
    void (async () => {
      const match = await findWorkspaceFileMatch(meta);
      if (
        scopedThreadKey(rightPanelHostRef(threadRef)) !== panelKey ||
        useRightPanelStore.getState().getUserActionRevision(panelRef) !== userActionRevision
      ) {
        return;
      }
      openAt(match ?? panelPath);
    })();
  };

  const revealFileInFileManager = (filePath: string): Promise<MarkdownHostActionResult> => {
    if (environmentId === null) {
      return Promise.resolve(
        AsyncResult.failure<void, PreferredEditorEnvironmentRequiredError>(
          Cause.fail(new PreferredEditorEnvironmentRequiredError({ targetPath: filePath })),
        ) as MarkdownHostActionResult,
      );
    }
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
      return Promise.resolve(
        AsyncResult.failure<void, Error>(
          Cause.fail(new Error(gt("This connection cannot reveal files on this environment."))),
        ) as MarkdownHostActionResult,
      );
    }
    return openInEditor({
      environmentId,
      input: { cwd: filePath, editor: "file-manager", reveal: true },
    }) as Promise<MarkdownHostActionResult>;
  };

  const openMarkdownFileInPreview = async (path: string): Promise<MarkdownHostActionResult> => {
    const preparedConnection = threadRef ? readPreparedConnection(threadRef.environmentId) : null;
    if (!threadRef || !canOperatePreview || preparedConnection === null) {
      return AsyncResult.failure<void, BrowserPreviewUnavailableError>(
        Cause.fail(
          new BrowserPreviewUnavailableError({
            message: gt("Environment is not connected."),
          }),
        ),
      ) as MarkdownHostActionResult;
    }
    return openFileInPreview({
      threadRef,
      filePath: path,
      workspaceRoot: cwd,
      httpBaseUrl: preparedConnection.httpBaseUrl,
      createAssetUrl,
      openPreview,
    }) as Promise<MarkdownHostActionResult>;
  };

  const isAppBundle = isMacOS && fileLinkMeta.filePath.endsWith(".app");
  const canOpenApp =
    environmentId !== null &&
    isAppBundle &&
    isClientHost &&
    canOperateHost &&
    availableEditors.includes("file-manager");
  const mediaPath = mediaSource ?? fileLinkMeta.filePath;
  const canPreviewMedia =
    mediaMimeTypeFromExtension(
      fileLinkMeta.basename.slice(fileLinkMeta.basename.lastIndexOf(".")),
    ) !== null;
  const panelPath =
    fileLinkMeta.workspaceRelativePath ??
    (!canPreviewMedia && isHostPath(fileLinkMeta.filePath) ? fileLinkMeta.filePath : null);
  const iconPath =
    isAppBundle && cwd
      ? resolveWorkspaceFilePath(fileLinkMeta.filePath, cwd)
      : fileLinkMeta.filePath;

  const openTargetInEditor = async (target: string): Promise<MarkdownHostActionResult> => {
    if (canOpenApp) {
      return openInEditor({
        environmentId,
        input: { cwd: iconPath, editor: "file-manager" },
      }) as Promise<MarkdownHostActionResult>;
    }
    return openInPreferredEditor(target) as Promise<MarkdownHostActionResult>;
  };

  const resolveCopyPaths = async () =>
    markdownFileCopyPaths(fileLinkMeta, await resolveHostPath(), cwd);
  const resolveDragPath = async () =>
    markdownFileEditorTarget(fileLinkMeta, await resolveHostPath());

  const chip = (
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
      onOpen={
        canOpenApp
          ? () => openTargetInEditor(iconPath)
          : canUseShellActions
            ? async () => {
                const target = markdownFileEditorTarget(fileLinkMeta, await resolveHostPath());
                return openTargetInEditor(target);
              }
            : undefined
      }
      resolveDragPath={resolveDragPath}
      resolveCopyPaths={resolveCopyPaths}
      onOpenInPanel={(path, line) => openFileInPanel(fileLinkMeta, path, line)}
      onOpenMedia={
        threadRef && canPreviewMedia
          ? () => openMarkdownMedia(mediaPath, fileLinkMeta.filePath)
          : undefined
      }
      openInEditorMenuLabel={canOpenApp ? gt("Open app") : preferredEditorMenuLabel}
      onReveal={
        canUseShellActions && revealInFileManagerLabel !== undefined
          ? async () => revealFileInFileManager((await resolveHostPath()).absolutePath)
          : undefined
      }
      revealLabel={revealInFileManagerLabel}
      onOpenInBrowser={
        threadRef &&
        canOperatePreview &&
        isPreviewAvailableFor(threadRef.environmentId) &&
        isBrowserPreviewFile(fileLinkMeta.filePath)
          ? () => openMarkdownFileInPreview(fileLinkMeta.filePath)
          : undefined
      }
    />
  );

  return <FileChipCwdContext value={cwd}>{chip}</FileChipCwdContext>;
}

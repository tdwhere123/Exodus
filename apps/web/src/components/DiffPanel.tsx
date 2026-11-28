import { useAtomValue } from "@effect/atom-react";
import { threadChangedRepositories } from "@exodus/client-runtime/execution";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@exodus/client-runtime/transport/rpc";
import { safeErrorLogAttributes } from "@exodus/client-runtime/host/diagnostics";
import type { ScopedThreadRef } from "@exodus/contracts/host";
import { anchoredToastManager } from "./ui/toast";
import { useGT, useMessages } from "gt-react";

import { ConnectedDiffPanel } from "~/hooks/diff/ConnectedDiffPanel";
import { useFilesystemReadAccess } from "~/state/filesystem";
import {
  useProject,
  useQuietThreadShell,
  useQuietThreadProjection,
  useQuietThreadVisibleTurnItems,
  useThreadCheckpointSummaries,
} from "~/state/entities";
import { useTurnItemDetail } from "~/state/queries";
import { serverEnvironment } from "~/state/server";
import { useFileContextMenuHandler } from "~/fileContextMenu";
import { useOpenInPreferredEditor } from "~/editorPreferences";
import type { DraftId } from "~/composerDraftStore";
import { openDiffFilePrimaryAction } from "~/diffFileActions";
import { useOpenLink } from "~/browser/useOpenLink";
import {
  resolveToolCallDiffTarget,
  selectThreadBranchBaseRef,
  selectThreadDiffPanelSelection,
  useDiffPanelSessionStore,
  useDiffPanelStore,
} from "~/diffPanelStore";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { updateClientSettings, useClientSettings } from "~/hooks/useSettings";
import { DiffPanelShell, type DiffPanelMode } from "./DiffPanelShell";
import { AnnotatableCodeView } from "./diffs/AnnotatableCodeView";
import { FileExplorerPane } from "./files/FileExplorerPane";

export default function ThreadDiffPanel({
  mode = "inline",
  threadRef,
  composerDraftTarget,
  workspaceMutationId,
  visible,
}: {
  mode?: DiffPanelMode;
  threadRef: ScopedThreadRef | null;
  composerDraftTarget: ScopedThreadRef | DraftId;
  workspaceMutationId: string | null;
  visible: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const resolvedTheme = useRenderedAppearance();
  const settings = useClientSettings((settings) => ({
    diffFilesCollapsed: settings.diffFilesCollapsed,
    diffIgnoreWhitespace: settings.diffIgnoreWhitespace,
    diffLayout: settings.diffLayout,
    timestampFormat: settings.timestampFormat,
    wordWrap: settings.wordWrap,
  }));
  const session = useDiffPanelSessionStore();
  const workspace = useQuietThreadShell(threadRef);
  const environmentId = workspace?.environmentId ?? null;
  const fileAccess = useFilesystemReadAccess(environmentId, messages);
  const project = useProject(
    workspace
      ? {
          environmentId: workspace.environmentId,
          projectId: workspace.projectId,
        }
      : null,
  );
  const projection = useQuietThreadProjection(threadRef);
  const turnDiffSummaries = useThreadCheckpointSummaries(threadRef);
  const selection = useDiffPanelStore((state) =>
    selectThreadDiffPanelSelection(state.byThreadKey, threadRef),
  );
  const rememberedBaseRef = useDiffPanelStore((state) =>
    selectThreadBranchBaseRef(state, threadRef),
  );
  const toolCallItems = useQuietThreadVisibleTurnItems(
    selection.kind === "tool-call" ? threadRef : null,
  );
  const toolCallDetail = useTurnItemDetail(
    selection.kind === "tool-call" && threadRef
      ? {
          ...resolveToolCallDiffTarget(selection, toolCallItems),
          environmentId: threadRef.environmentId,
        }
      : null,
  );
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const openInPreferredEditor = useOpenInPreferredEditor(
    environmentId,
    serverConfig?.availableEditors ?? [],
  );
  const onFileContextMenu = useFileContextMenuHandler(environmentId);
  const openLink = useOpenLink(threadRef);

  return (
    <ConnectedDiffPanel
      visible={visible}
      workspaceMutationId={workspaceMutationId}
      resolvedTheme={resolvedTheme}
      settings={settings}
      diffIgnoreWhitespace={session.ignoreWhitespace ?? settings.diffIgnoreWhitespace}
      onIgnoreWhitespace={session.setIgnoreWhitespace}
      onDiffLayout={(diffLayout) => updateClientSettings({ diffLayout })}
      fileAccess={fileAccess}
      workspace={workspace}
      project={project}
      changedRepositories={projection ? threadChangedRepositories(projection.projection) : []}
      turnDiffSummaries={turnDiffSummaries}
      checkpointTarget={{ environmentId, threadId: threadRef?.threadId ?? null }}
      toolCallDetail={toolCallDetail}
      selection={
        selection.kind === "tool-call"
          ? { kind: "tool-call", identity: `${selection.threadId}:${selection.itemId}` }
          : selection
      }
      rememberedBaseRef={rememberedBaseRef}
      sessionKey={threadRef ? `${threadRef.environmentId}:${threadRef.threadId}` : null}
      collapsedFiles={session.collapsedFileKeysByScopeKey}
      onUpdateCollapsedFiles={session.updateCollapsedFileKeys}
      onReconcileTurns={(turns) => {
        if (threadRef) useDiffPanelStore.getState().reconcileTurnSelection(threadRef, turns);
      }}
      onSelectTurn={(turn) => {
        if (threadRef) useDiffPanelStore.getState().selectTurn(threadRef, turn);
      }}
      onSelectGitScope={(scope) => {
        if (threadRef) useDiffPanelStore.getState().selectGitScope(threadRef, scope);
      }}
      onSelectBranchBase={(baseRef) => {
        if (threadRef) useDiffPanelStore.getState().selectBranchBaseRef(threadRef, baseRef);
      }}
      onSelectTurnRepository={(turn, repository) => {
        if (threadRef)
          useDiffPanelStore.getState().selectTurnRepository(threadRef, turn, repository);
      }}
      onSelectCommit={(sha) => {
        if (threadRef) useDiffPanelStore.getState().selectCommit(threadRef, sha);
      }}
      openLink={openLink}
      onFileContextMenu={onFileContextMenu}
      onCopyPathError={(error, anchor) =>
        anchoredToastManager.add({
          type: "error",
          title: gt("Failed to copy"),
          description: error.message,
          positionerProps: { anchor },
        })
      }
      onOpenFile={({ outsideWorkspace, ...target }) => {
        openDiffFilePrimaryAction({
          ...target,
          threadRef: outsideWorkspace ? null : threadRef,
          openInEditor: (targetPath) => {
            void (async () => {
              const result = await openInPreferredEditor(targetPath);
              if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
                console.warn("Failed to open diff file in editor.", {
                  operation: "open-diff-file",
                  ...threadRef,
                  ...safeErrorLogAttributes(squashAtomCommandFailure(result)),
                });
              }
            })();
          },
        });
      }}
      renderShell={(header, body) => (
        <DiffPanelShell mode={mode} header={header}>
          {body}
        </DiffPanelShell>
      )}
      renderFileTree={(tree) => (
        <FileExplorerPane
          resizable
          storageKey="exodus:diff-file-tree-width"
          defaultWidthFraction={0.4}
          resizeLabel={gt("Resize Changes files")}
        >
          {tree}
        </FileExplorerPane>
      )}
      renderCodeView={(view) => (
        <AnnotatableCodeView
          key={view.codeViewKey}
          {...view}
          composerDraftTarget={composerDraftTarget}
        />
      )}
    />
  );
}

import type { EnvironmentConnectionPhase } from "@exodus/client-runtime/host/connection";
import { selectPendingProjectGrantRequestForMainSwitch } from "@exodus/client-runtime/access";
import type { selectConversationWorkLocation } from "@exodus/client-runtime/conversation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { ClientSettings } from "@exodus/contracts/host";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type { BotId, EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import type { WorkbenchFolderCommand, WorkbenchFolderResult } from "@exodus/contracts/workspace";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { newExodusRequestId } from "~/environments/exodus";
import { projectEnvironment } from "~/environments/workspace/projects";
import { AddProjectFolderDialog } from "~/host/overlays/AddProjectFolderDialog";
import { useAtomCommand } from "~/rpc/atomHooks";
import { useCopyToClipboard, namedClipboardTarget } from "~/ui/hooks/useCopyToClipboard";
import { CaretDown, FolderSimple } from "~/ui/icons";
import {
  Menu,
  MenuPopup,
  MenuTrigger,
  MenuItem,
  MenuItemLabel,
  MenuSeparator,
  MenuSub,
  MenuSubTrigger,
  MenuSubPopup,
} from "~/ui/overlays/menu";

import { projectConversationHeaderState } from "./headerController";
import { useSegmentActions } from "./headerSegmentActions";
import { HeaderProjectMenuItems } from "./HeaderSegmentMenus";
import type {
  ConversationHeaderProjection,
  HeaderProjectLike,
  HeaderProjectOption,
  ProjectGrantRequiredOutcome,
  SegmentDispatchInput,
} from "./headerTypes";
import { ProjectGrantConfirmDialog, submitProjectGrantConfirm } from "./ProjectGrantConfirmDialog";
import { workLocationLabel } from "./workLocation";

function useAddProjectFolderAction(input: {
  environmentId: EnvironmentId | null;
  botId: BotId | null;
  domainState: DomainProjectionState;
  projection: ConversationHeaderProjection | null;
  onDispatchEnvelope: (envelope: CommandEnvelope) => Promise<SegmentDispatchInput>;
  onSelectProject: (option: HeaderProjectOption) => void;
  onError: (message: string | null) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [added, setAdded] = useState<{ projectId: ProjectId; workspaceRoot: string } | null>(null);
  const folderCommand = useAtomCommand(projectEnvironment.workbenchFolder, {
    reportFailure: false,
  });
  const submit = async (command: WorkbenchFolderCommand): Promise<WorkbenchFolderResult> => {
    if (!input.environmentId) return { kind: "failed" };
    const result = await folderCommand({ environmentId: input.environmentId, input: command });
    return result._tag === "Success" ? result.value : { kind: "failed" };
  };
  const onRegistered = (folder: {
    projectId: ProjectId;
    workspaceRoot: string;
    access?: "read" | "work";
  }) => {
    setAdded(folder);
    if (input.botId !== null && folder.access !== undefined) {
      input.onError(null);
      setSwitching(true);
      const { botId, domainState, projection } = input;
      void submitProjectGrantConfirm({
        access: folder.access,
        blocker: {
          kind: "grantRequired",
          botId,
          projectId: folder.projectId,
          conversationId: projection?.conversationId ?? null,
          currentBindingId: projection?.currentSegment?.binding.bindingId ?? null,
          pointerVersion: projection?.expectedVersion ?? null,
          pendingRequest: selectPendingProjectGrantRequestForMainSwitch(
            domainState,
            botId,
            folder.projectId,
            projection?.conversationId ?? undefined,
          ),
        },
        domainState,
        grantReason: gt("User granted project access to switch this conversation."),
        onDispatchEnvelope: input.onDispatchEnvelope,
        createRequestId: newExodusRequestId,
      })
        .then((result) => {
          if (result.kind !== "completed") input.onError(result.message);
        })
        .finally(() => setSwitching(false));
      return;
    }
    input.onSelectProject({
      projectId: folder.projectId,
      title: folder.workspaceRoot,
      workspaceRoot: folder.workspaceRoot,
      isCurrent: false,
      hasGrant: false,
      requiresGrantPrompt: true,
      grant: null,
      pendingGrantRequest: null,
      existingValidBindingId: null,
    });
  };
  return { open, setOpen, added, switching, submit, onRegistered };
}

function WorkLocationMenuInfo(p: {
  running: { readonly host: string; readonly cwd: string } | null | undefined;
  host: string | null;
  cwd: string | null;
  label: string;
  branch: string | null;
  connection: "connected" | "connecting" | "disconnected";
  isCopied: boolean;
  onOpenFolder?: (() => boolean) | undefined;
  onCopyPath: () => void;
  onOpenFolderError: () => void;
}) {
  const gt = useGT();
  return (
    <>
      <div data-slot="location-info">
        <span>{p.host ?? gt("Controller")}</span>
        <bdi dir="ltr">{p.cwd ?? p.label}</bdi>
        {p.branch && <span>{gt("Git branch · {branch}", { branch: p.branch })}</span>}
        {p.connection === "disconnected" && <span>{gt("Disconnected")}</span>}
      </div>
      {p.running !== undefined && (
        <div data-slot="location-info">
          <span>{gt("Current run started in")}</span>
          <bdi dir="ltr">{p.running ? p.running.host + " · " + p.running.cwd : gt("Unknown")}</bdi>
        </div>
      )}
      {p.cwd && (
        <>
          {p.onOpenFolder && (
            <MenuItem
              onClick={() => {
                if (!p.onOpenFolder?.()) p.onOpenFolderError();
              }}
            >
              <MenuItemLabel>{gt("Open folder")}</MenuItemLabel>
            </MenuItem>
          )}
          <MenuItem onClick={p.onCopyPath}>
            <MenuItemLabel>{p.isCopied ? gt("Copied") : gt("Copy full path")}</MenuItemLabel>
          </MenuItem>
          <div data-slot="location-info">
            {gt(
              "Folder locking is unavailable. Commands and background tasks may run elsewhere without asking each time.",
            )}
          </div>
        </>
      )}
    </>
  );
}

export function ConversationWorkLocation({
  environmentId = null,
  domainState,
  projects,
  botId,
  location,
  running,
  host,
  display,
  onOpenFolder,
  online,
  connectionPhase = online ? "connected" : "offline",
  readOnly = false,
  onDispatchEnvelope,
}: {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly domainState: DomainProjectionState;
  readonly projects: readonly HeaderProjectLike[];
  readonly botId: BotId | null;
  readonly location: ReturnType<typeof selectConversationWorkLocation>;
  /** Undefined means no active run. Null means its start location is unknown. */
  readonly running?: { readonly host: string; readonly cwd: string } | null | undefined;
  readonly host: string | null;
  readonly display: ClientSettings["workLocationDisplay"];
  readonly onOpenFolder?: (() => boolean) | undefined;
  readonly online: boolean;
  /** Transport state is separate from authorization/readiness of the current projection. */
  readonly connectionPhase?: EnvironmentConnectionPhase;
  readonly readOnly?: boolean;
  readonly onDispatchEnvelope: (envelope: CommandEnvelope) => Promise<SegmentDispatchInput>;
}) {
  const gt = useGT();
  const projection =
    botId === null ? null : projectConversationHeaderState({ domainState, botId, projects });
  const [blocker, setBlocker] = useState<ProjectGrantRequiredOutcome | null>(null);
  const {
    actionPending,
    actionError,
    setActionError,
    handleSelectProject,
    handleReturnToProjectless,
  } = useSegmentActions(
    {
      domainState,
      botId,
      onDispatchEnvelope,
      onGrantRequired: setBlocker,
      createRequestId: newExodusRequestId,
    },
    projection,
  );
  const addFolder = useAddProjectFolderAction({
    environmentId,
    botId,
    domainState,
    projection,
    onDispatchEnvelope,
    onSelectProject: handleSelectProject,
    onError: setActionError,
  });
  const busy = actionPending || addFolder.switching;
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: namedClipboardTarget(gt("Full path")),
  });
  const project =
    location.kind === "bound" ? projects.find((p) => p.id === location.projectId) : null;
  const cwd = location.kind === "bound" && !project?.isScratch ? location.cwd : null;
  const branch = location.kind === "bound" ? location.branch : null;
  const connection =
    connectionPhase === "connected"
      ? "connected"
      : connectionPhase === "offline" ||
          connectionPhase === "error" ||
          connectionPhase === "unsupported"
        ? "disconnected"
        : "connecting";
  const label =
    connection === "disconnected"
      ? gt("Disconnected")
      : connection === "connecting"
        ? gt("Connecting")
        : busy
          ? gt("Switching folder…")
          : location.kind === "unknown"
            ? online
              ? gt("Location unknown")
              : gt("Loading conversation state…")
            : cwd
              ? workLocationLabel(
                  cwd,
                  project?.workspaceRoot ?? null,
                  projects.flatMap((p) =>
                    p.workspaceRoot && !p.isScratch ? [p.workspaceRoot] : [],
                  ),
                  display,
                )
              : projection
                ? gt("Select project")
                : gt("No folder");
  const runningElsewhere =
    running !== undefined &&
    (running === null || running.cwd !== (location.kind === "bound" ? location.cwd : null));
  const description = [
    runningElsewhere && gt("Next message"),
    host,
    label,
    online && !busy && branch,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      <Menu>
        <MenuTrigger
          render={
            <button
              type="button"
              data-slot="conversation-header-project"
              data-projectless={!cwd || undefined}
              aria-label={description}
              aria-description={cwd ?? undefined}
              aria-busy={busy}
            />
          }
        >
          <FolderSimple size={13} aria-hidden="true" />
          {host && <span data-slot="location-host">{host}</span>}
          <span data-slot="conversation-header-project-name" dir={cwd ? "rtl" : undefined}>
            <bdi dir="ltr">{label}</bdi>
          </span>
          <CaretDown size={11} aria-hidden="true" />
        </MenuTrigger>
        <MenuPopup
          align="start"
          side="top"
          width="content"
          className="w-[min(19rem,calc(100vw-1rem))]"
        >
          {projection && (
            <>
              <HeaderProjectMenuItems
                projection={projection}
                actionPending={busy || !online || readOnly}
                onSelectProject={handleSelectProject}
                onReturnToProjectless={handleReturnToProjectless}
                onAddProjectFolder={
                  environmentId && online && !readOnly ? () => addFolder.setOpen(true) : undefined
                }
              />
            </>
          )}
          {runningElsewhere && (
            <div data-slot="location-info">
              <T>Next message</T> · {label}
            </div>
          )}
          {(cwd || runningElsewhere || !online || host) && (
            <>
              {projection && <MenuSeparator />}
              <MenuSub>
                <MenuSubTrigger>
                  <MenuItemLabel>
                    <T>Location details</T>
                  </MenuItemLabel>
                </MenuSubTrigger>
                <MenuSubPopup>
                  <WorkLocationMenuInfo
                    running={runningElsewhere ? running : undefined}
                    host={host}
                    cwd={cwd}
                    label={label}
                    branch={branch}
                    connection={connection}
                    isCopied={isCopied}
                    onOpenFolder={onOpenFolder}
                    onCopyPath={() => {
                      if (cwd) void copyToClipboard(cwd, undefined);
                    }}
                    onOpenFolderError={() => setActionError(gt("Could not open folder."))}
                  />
                </MenuSubPopup>
              </MenuSub>
            </>
          )}
        </MenuPopup>
      </Menu>
      {actionError && <span role="alert">{actionError}</span>}
      {blocker && (
        <ProjectGrantConfirmDialog
          blocker={blocker}
          projectName={
            projects.find((p) => p.id === blocker.projectId)?.workspaceRoot ??
            (addFolder.added?.projectId === blocker.projectId
              ? addFolder.added.workspaceRoot
              : undefined)
          }
          domainState={domainState}
          onClose={() => setBlocker(null)}
          onDispatchEnvelope={onDispatchEnvelope}
          createRequestId={newExodusRequestId}
        />
      )}
      {environmentId && (
        <AddProjectFolderDialog
          open={addFolder.open}
          onOpenChange={addFolder.setOpen}
          environmentId={environmentId}
          grantTarget={
            projection
              ? { botName: projection.bot?.name ?? gt("This Bot"), defaultAccess: "read" }
              : undefined
          }
          description={<T>Add a local folder on this host and switch this conversation into it.</T>}
          onRegistered={addFolder.onRegistered}
          onSubmit={addFolder.submit}
        />
      )}
    </>
  );
}

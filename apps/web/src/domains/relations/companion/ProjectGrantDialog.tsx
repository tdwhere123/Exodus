import {
  makeApproveProjectGrantRequestEnvelope,
  makeGrantBotProjectEnvelope,
  type selectPendingProjectGrantRequestForMainSwitch,
} from "@exodus/client-runtime/access";
import { makeSegmentSwitchProjectEnvelope } from "@exodus/client-runtime/conversation";
import { errorDisplayMessage } from "@exodus/client-runtime/host/diagnostics";
import type {
  BotId,
  EntityVersion,
  EnvironmentId,
  ProjectId,
} from "@exodus/contracts/protocol/identity";
import { T, useGT, useMessages } from "gt-react";

import { newExodusRequestId, type useExodusDispatchCommand } from "~/environments/exodus";
import { toastManager } from "~/ui/layout/toast";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/ui/overlays/alert-dialog";
import { Button } from "~/ui/primitives/button";
import { withUiCleanup } from "~/ui/withUiCleanup";
import { ProjectAccessSelect } from "../bot-config/ProjectAccessSelect";

export interface CompanionProjectGrantPrompt {
  readonly pointerVersion: EntityVersion | null;
  readonly id: ProjectId;
  readonly name: string;
  readonly botId: BotId;
  readonly environmentId: EnvironmentId;
  readonly revision: number | null;
  readonly pending: ReturnType<typeof selectPendingProjectGrantRequestForMainSwitch>;
}

interface CompanionGrantContext {
  readonly targetEnvironmentId: EnvironmentId | null;
  readonly botId: BotId | null;
  readonly rawBot: { readonly name: string } | undefined;
  readonly dispatchCommand: ReturnType<typeof useExodusDispatchCommand>;
  readonly currentMainBinding: { readonly version: EntityVersion } | null;
}

interface CompanionGrantSelection {
  readonly grantPromptProject: CompanionProjectGrantPrompt | null;
  readonly setGrantPromptProject: (next: CompanionProjectGrantPrompt | null) => void;
  readonly access: "read" | "work";
  readonly setAccess: (next: "read" | "work") => void;
  readonly projectSwitching: boolean;
  readonly setProjectSwitching: (next: boolean) => void;
}

function formatReceiptError(
  error: { readonly _tag: string; readonly message?: string },
  fallback: string,
) {
  return typeof error.message === "string" && error.message.trim().length > 0
    ? error.message
    : fallback;
}

function useConfirmGrant(data: CompanionGrantContext, selection: CompanionGrantSelection) {
  const { targetEnvironmentId, botId, dispatchCommand, currentMainBinding } = data;
  const {
    grantPromptProject,
    projectSwitching,
    setProjectSwitching,
    setGrantPromptProject,
    access,
  } = selection;
  const gt = useGT();
  const resolveMessage = useMessages();
  return async () => {
    if (
      grantPromptProject &&
      grantPromptProject.pointerVersion !== (currentMainBinding?.version ?? null)
    ) {
      setGrantPromptProject(null);
      toastManager.add({
        type: "error",
        title: gt("Conversation segment changed elsewhere. Refresh and try again."),
      });
      return;
    }
    if (
      grantPromptProject === null ||
      grantPromptProject.botId !== botId ||
      grantPromptProject.environmentId !== targetEnvironmentId ||
      targetEnvironmentId === null ||
      botId === null ||
      projectSwitching
    ) {
      return;
    }
    setProjectSwitching(true);
    return withUiCleanup(
      async () => {
        const { pending } = grantPromptProject;
        const grantResult = await dispatchCommand(
          targetEnvironmentId,
          pending
            ? makeApproveProjectGrantRequestEnvelope({
                requestId: newExodusRequestId(),
                grantRequestId: pending.requestId,
                expectedVersion: pending.version,
                access,
              })
            : makeGrantBotProjectEnvelope({
                access,
                requestId: newExodusRequestId(),
                expectedVersion: grantPromptProject.revision,
                botId,
                projectId: grantPromptProject.id,
                reason: gt("Granted from Companion Card"),
              }),
        );
        if (grantResult._tag === "Failure") {
          toastManager.add({
            type: "error",
            title: gt("Could not grant project access"),
            description:
              errorDisplayMessage(grantResult.cause, resolveMessage) ??
              gt("Could not grant project access."),
          });
          return;
        }
        if (grantResult.value.outcome.kind === "error") {
          toastManager.add({
            type: "error",
            title: gt("Could not grant project access"),
            description: formatReceiptError(
              grantResult.value.outcome.error,
              gt("Could not grant project access."),
            ),
          });
          return;
        }
        const targetId = grantPromptProject.id;
        setGrantPromptProject(null);
        if (pending) return;
        const switchResult = await dispatchCommand(
          targetEnvironmentId,
          makeSegmentSwitchProjectEnvelope({
            requestId: newExodusRequestId(),
            botId,
            projectId: targetId,
            expectedVersion: currentMainBinding?.version ?? null,
          }),
        );
        if (switchResult._tag === "Failure") {
          toastManager.add({
            type: "error",
            title: gt("Could not attach project"),
            description:
              errorDisplayMessage(switchResult.cause, resolveMessage) ??
              gt("Could not attach project."),
          });
        } else if (switchResult.value.outcome.kind === "error") {
          toastManager.add({
            type: "error",
            title: gt("Could not attach project"),
            description: formatReceiptError(
              switchResult.value.outcome.error,
              gt("Could not attach project."),
            ),
          });
        }
      },
      () => {
        setProjectSwitching(false);
      },
    );
  };
}

export function ProjectGrantDialog({
  data,
  selection,
}: {
  readonly data: CompanionGrantContext;
  readonly selection: CompanionGrantSelection;
}) {
  const { botId, targetEnvironmentId, rawBot } = data;
  const { grantPromptProject, setGrantPromptProject, access, setAccess, projectSwitching } =
    selection;
  const gt = useGT();
  const handleConfirmGrantAndBind = useConfirmGrant(data, selection);
  return (
    <AlertDialog
      open={
        grantPromptProject !== null &&
        grantPromptProject.botId === botId &&
        grantPromptProject.environmentId === targetEnvironmentId
      }
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !projectSwitching) setGrantPromptProject(null);
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {gt("Grant access to {project}?", {
              project: grantPromptProject?.name ?? "",
            })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {gt("{bot} does not have permission for {project} yet. Grant access and attach it?", {
              bot: rawBot?.name ?? gt("This Bot"),
              project: grantPromptProject?.name ?? "",
            })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ProjectAccessSelect
          label={gt("Project access")}
          value={access}
          disabled={projectSwitching}
          onChange={setAccess}
        />
        <p className="text-xs text-(--ex-text-muted)">
          {access === "read"
            ? gt("Allow the Bot to read and search files in this project.")
            : gt(
                "Allow the Bot to read and edit files in this project. Some actions still need separate approval.",
              )}
        </p>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button type="button" variant="outline" />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button
            type="button"
            disabled={projectSwitching}
            onClick={() => void handleConfirmGrantAndBind()}
          >
            <T>Grant and attach</T>
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

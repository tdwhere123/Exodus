import { createPersonalReadFolderAccess } from "@exodus/client-runtime/access";
import type { EnvironmentPresentation } from "@exodus/client-runtime/host/connection";
import { AuthAccessWriteScope, AuthFilesystemReadScope } from "@exodus/contracts/access";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { msg } from "gt-react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { environmentPresentations, readPrimaryEnvironmentId } from "~/environments/environments";
import { readEnvironmentScope } from "~/environments/access";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { m } from "~/i18n/messages";
import { getDesktopBridge } from "~/platform/platformBridge";
import { toastManager } from "~/ui/layout/toast";

const personalReadFolderAccess = createPersonalReadFolderAccess(connectionAtomRuntime);
export const personalReadFoldersCommand = personalReadFolderAccess.manage;
export const personalReadFoldersQuery = personalReadFolderAccess.list;

export function isPersonalReadHost(
  environmentId: EnvironmentId,
  primaryEnvironmentId: EnvironmentId | null,
  presentation: EnvironmentPresentation | null,
): boolean {
  return (
    primaryEnvironmentId === environmentId &&
    presentation?.entry.target._tag === "PrimaryConnectionTarget" &&
    presentation.entry.target.environmentId === environmentId &&
    presentation.connection.phase === "connected" &&
    presentation.serverConfig?.environment.environmentId === environmentId &&
    getDesktopBridge() !== undefined
  );
}

/** Recheck the actual registered Host and access scope after any asynchronous picker/RPC. */
export function isCurrentPersonalReadHost(environmentId: EnvironmentId): boolean {
  return (
    isPersonalReadHost(
      environmentId,
      readPrimaryEnvironmentId(),
      appAtomRegistry.get(environmentPresentations.presentationAtom(environmentId)),
    ) &&
    readEnvironmentScope(environmentId, AuthAccessWriteScope) &&
    readEnvironmentScope(environmentId, AuthFilesystemReadScope)
  );
}

/** Optional setup hint after a real Bot creation. Nothing is granted by the toast. */
export async function offerPersonalReadSetup(environmentId: EnvironmentId, onOpen: () => void) {
  if (!isCurrentPersonalReadHost(environmentId)) return;
  const bridge = getDesktopBridge();
  if (!bridge?.getPersonalFolderCandidates) return;
  const candidates = await bridge
    .getPersonalFolderCandidates({ targetEnvironmentId: environmentId })
    .catch(() => []);
  if (!candidates.length || !isCurrentPersonalReadHost(environmentId)) return;
  toastManager.add({
    title: m(msg("Personal files for this Bot")),
    description: m(msg("Choose folders this Bot may read. You can do this later.")),
    actionProps: {
      children: m(msg("Review folders")),
      onClick: () => {
        if (isCurrentPersonalReadHost(environmentId)) onOpen();
      },
    },
  });
}

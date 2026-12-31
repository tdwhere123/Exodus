import {
  createEnvironmentRpcCommand,
  createEnvironmentQueryAtomFamily,
} from "@exodus/client-runtime/transport/rpc";
import type { EnvironmentPresentation } from "@exodus/client-runtime/host/connection";
import { AuthAccessWriteScope, AuthFilesystemReadScope } from "@exodus/contracts/access";
import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { EXODUS_PERSONAL_READ_FOLDER_METHODS } from "@exodus/contracts/protocol/rpc";
import { msg } from "gt-react";
import * as Effect from "effect/Effect";
import { AtomRegistry } from "effect/reactivity";

import { connectionAtomRuntime } from "~/connection/runtime";
import { environmentPresentations, readPrimaryEnvironmentId } from "~/environments/environments";
import { readEnvironmentScope } from "~/environments/access";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { m } from "~/i18n/messages";
import { getDesktopBridge } from "~/platform/platformBridge";
import { toastManager } from "~/ui/layout/toast";

export const personalReadFoldersCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:personal-read-folders:manage",
  tag: EXODUS_PERSONAL_READ_FOLDER_METHODS.manage,
});

const readPersonalReadFolders = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:personal-read-folders:read",
  tag: EXODUS_PERSONAL_READ_FOLDER_METHODS.list,
});

// Like other private, guarded reads, use the checked command inside a non-persisted query.
const listPersonalReadFolders = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:personal-read-folders:list",
  execute: Effect.fn("PersonalReadFolders.list")(function* (target: {
    readonly environmentId: EnvironmentId;
    readonly botId: BotId;
  }) {
    const registry = yield* AtomRegistry.AtomRegistry;
    return yield* readPersonalReadFolders.run(registry, {
      environmentId: target.environmentId,
      input: { botId: target.botId },
    });
  }),
  idleTtlMs: 0,
  staleTimeMs: 0,
});

export const personalReadFoldersQuery = (environmentId: EnvironmentId, botId: BotId) =>
  listPersonalReadFolders({ environmentId, input: { environmentId, botId } });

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

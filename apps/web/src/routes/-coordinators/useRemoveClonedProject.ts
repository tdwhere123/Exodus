import { thrownErrorMessage } from "@exodus/client-runtime/host/diagnostics";
import { squashAtomCommandFailure } from "@exodus/client-runtime/transport/rpc";
import type { ScopedProjectRef } from "@exodus/contracts/host";
import { msg } from "gt-react";

import { m } from "~/i18n/messages";
import { waitForProjectRemoval } from "~/environments/entities";
import { projectEnvironment } from "~/environments/workspace/projects";
import { useAtomCommand } from "~/rpc/atomHooks";
import { toastManager } from "~/ui/layout/toast";

export function useRemoveClonedProject() {
  const deleteProject = useAtomCommand(projectEnvironment.delete, { reportFailure: false });

  return async (projectRef: ScopedProjectRef) => {
    const result = await deleteProject({
      environmentId: projectRef.environmentId,
      // Leave deletion unforced so a thread created since the failed clone cannot be silently deleted.
      input: { projectId: projectRef.projectId },
    });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: m(msg("Failed to remove project")),
        description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
      });
      return false;
    }
    await waitForProjectRemoval(projectRef);
    return true;
  };
}

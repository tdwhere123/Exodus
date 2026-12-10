import { projectCloneProgressSummary } from "@exodus/client-runtime/host";
import { thrownErrorMessage } from "@exodus/client-runtime/host/diagnostics";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@exodus/client-runtime/transport/rpc";
import type { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import { projectCloneDisplayName, type ProjectCloneSnapshot } from "@exodus/contracts/workspace";
import { useNavigate } from "@tanstack/react-router";
import { msg } from "gt-react";
import { useEffect, useRef } from "react";

import { useRemoveClonedProject } from "./useRemoveClonedProject";
import { m } from "~/i18n/messages";
import { useEnvironments } from "~/environments/environments";
import {
  isProjectCloneToastSilenced,
  useEnvironmentProjectClones,
} from "~/routes/-coordinators/projectClones";
import { sourceControlEnvironment } from "~/environments/workspace/sourceControl";
import { useAtomCommand } from "~/rpc/atomHooks";
import { toastManager } from "~/ui/layout/toast";

export function ProjectCloneToastCoordinator() {
  const { environments } = useEnvironments();
  return environments.map((environment) => (
    <EnvironmentCloneToasts
      key={environment.environmentId}
      environmentId={environment.environmentId}
    />
  ));
}

interface TrackedToast {
  readonly toastId: ReturnType<typeof toastManager.add>;
  readonly renderedKey: string;
  readonly phase: ProjectCloneSnapshot["phase"];
  readonly startedAt: ProjectCloneSnapshot["startedAt"];
  readonly closed?: true;
}

function renderKey(clone: ProjectCloneSnapshot): string {
  return `${clone.phase}:${clone.stage}:${clone.percent ?? ""}:${clone.detail ?? ""}:${clone.stalled === true}:${clone.error ?? ""}`;
}

async function runCloneAction(
  title: string,
  action: () => Promise<AtomCommandResult<unknown, unknown>>,
) {
  const result = await action();
  if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title,
      description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
      data: { actionLayout: "stacked-end", avoidWorkspaceHeader: true },
    });
  }
}

function EnvironmentCloneToasts({ environmentId }: { environmentId: EnvironmentId }) {
  const clones = useEnvironmentProjectClones(environmentId);
  const navigate = useNavigate();
  const cancelClone = useAtomCommand(sourceControlEnvironment.cancelProjectClone, {
    reportFailure: false,
  });
  const retryClone = useAtomCommand(sourceControlEnvironment.retryProjectClone, {
    reportFailure: false,
  });
  const removeClonedProject = useRemoveClonedProject();
  const toasts = useRef(new Map<ProjectId, TrackedToast>());

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- opens, updates and closes imperative toastManager toasts to match the current project clones
  useEffect(() => {
    const seen = new Set<ProjectId>();
    for (const clone of clones) {
      seen.add(clone.projectId);
      const key = renderKey(clone);
      const tracked = toasts.current.get(clone.projectId);
      const sameAttempt = tracked?.startedAt === clone.startedAt;
      const name = projectCloneDisplayName(clone);
      const closeToast = () => {
        const current = toasts.current.get(clone.projectId);
        if (!current) return;
        toastManager.close(current.toastId);
        toasts.current.delete(clone.projectId);
      };
      const ref = { environmentId, projectId: clone.projectId };
      if (sameAttempt && tracked.renderedKey === key) continue;
      if (
        isProjectCloneToastSilenced(ref) &&
        (clone.phase === "running" || clone.phase === "done")
      ) {
        closeToast();
        continue;
      }
      if (
        sameAttempt &&
        tracked.closed &&
        (tracked.phase !== "running" || clone.phase !== "failed")
      ) {
        continue;
      }

      const showToast = (options: Parameters<typeof toastManager.add>[0]) => {
        const rendered = { renderedKey: key, phase: clone.phase, startedAt: clone.startedAt };
        if (tracked && !tracked.closed) {
          toastManager.update(tracked.toastId, options);
          toasts.current.set(clone.projectId, { toastId: tracked.toastId, ...rendered });
          return;
        }

        const toastId = toastManager.add({
          ...options,
          // Updates to a closing toast are ignored, even before it has been removed.
          onClose: () => {
            const current = toasts.current.get(clone.projectId);
            if (current?.toastId === toastId) {
              toasts.current.set(clone.projectId, { ...current, closed: true });
            }
          },
        });
        toasts.current.set(clone.projectId, { toastId, ...rendered });
      };

      if (clone.phase === "running") {
        showToast({
          type: "loading",
          title: m(msg("Cloning {name}", { name })),
          description: projectCloneProgressSummary(clone, m),
          timeout: 0,
          actionProps: {
            children: m(msg("Cancel")),
            onClick: () => {
              void runCloneAction(m(msg("Failed to cancel clone")), () =>
                cancelClone({ environmentId, input: { projectId: clone.projectId } }),
              );
            },
          },
          data: { actionLayout: "stacked-end", avoidWorkspaceHeader: true, hideCopyButton: true },
        });
        continue;
      }

      if (clone.phase === "done") {
        showToast({
          type: "success",
          title: m(msg("Cloned {name}", { name })),
          description: clone.destinationPath,
          timeout: 8_000,
          actionProps: {
            children: m(msg("Open project")),
            onClick: () => {
              closeToast();
              void navigate({ to: "/" });
            },
          },
          data: { actionLayout: "stacked-end", avoidWorkspaceHeader: true, hideCopyButton: true },
        });
        continue;
      }

      const cancelled = clone.phase === "cancelled";
      showToast({
        type: cancelled ? "info" : "error",
        title: cancelled
          ? m(msg("Cancelled cloning {name}", { name }))
          : m(msg("Failed to clone {name}", { name })),
        description: cancelled
          ? clone.destinationPath
          : (clone.error ?? m(msg("The clone failed."))),
        timeout: 0,
        actionProps: {
          children: m(msg("Retry")),
          onClick: () => {
            void runCloneAction(m(msg("Failed to retry clone")), () =>
              retryClone({ environmentId, input: { projectId: clone.projectId } }),
            );
          },
        },
        data: {
          actionLayout: "stacked-end",
          avoidWorkspaceHeader: true,
          ...(cancelled ? { hideCopyButton: true } : {}),
          secondaryActionProps: {
            children: m(msg("Remove project")),
            onClick: () => {
              void removeClonedProject({ environmentId, projectId: clone.projectId });
            },
          },
        },
      });
    }

    for (const [projectId, tracked] of toasts.current) {
      if (seen.has(projectId)) continue;
      if (tracked.phase !== "done") toastManager.close(tracked.toastId);
      toasts.current.delete(projectId);
    }
  }, [cancelClone, clones, environmentId, navigate, removeClonedProject, retryClone]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- closes every tracked clone toast in toastManager when the coordinator unmounts
  useEffect(
    () => () => {
      for (const tracked of toasts.current.values()) toastManager.close(tracked.toastId);
      toasts.current.clear();
    },
    [],
  );

  return null;
}

import { useAtomValue } from "@effect/atom-react";
import { selectActiveBots } from "@exodus/client-runtime/bot";
import { selectMainBindingForBot } from "@exodus/client-runtime/conversation";
import { thrownErrorMessage } from "@exodus/client-runtime/host/diagnostics";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@exodus/client-runtime/transport/rpc";
import { findProjectByPath, inferProjectTitleFromPath } from "@exodus/client-runtime/workspace";
import type { DesktopAppActivationRequest, ScopedProjectRef } from "@exodus/contracts/host";
import type { ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import { FileResourceRef } from "@exodus/contracts/protocol/resource-ref";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import { handleDesktopAppActivationRequest } from "~/host/desktopAppActivation";
import { newProjectId, newThreadId } from "~/host/identity/clientIds";
import { m } from "~/i18n/messages";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { resourcePanes } from "~/space/spaceLayout";
import { defaultSpaceStore } from "~/space/spaceStore";
import { readProjects, readThreadShells, waitForProject } from "~/environments/entities";
import { useEnvironment } from "~/environments/environments";
import { useExodusDomainProjection } from "~/environments/exodus";
import { localEnvironmentIdAtom } from "~/environments/primaryEnvironment";
import { projectEnvironment } from "~/environments/workspace/projects";
import { useEnvironmentShellHasSnapshot } from "~/environments/shell";
import { useAtomCommand } from "~/rpc/atomHooks";
import { useOrchestrationCommand } from "~/environments/access";
import { toastManager } from "~/ui/layout/toast";

const decodeFileResourceRef = Schema.decodeUnknownOption(FileResourceRef);

function focusOrOpenProjectFiles(projectRef: ScopedProjectRef, workspaceRoot: string | null) {
  const snapshot = defaultSpaceStore.getSnapshot();
  for (const [index, pane] of resourcePanes(snapshot.effectiveLayout.resources).entries()) {
    const existing = pane.views.find(
      (view) => view.resource.kind === "file" && view.resource.projectId === projectRef.projectId,
    );
    if (existing) {
      defaultSpaceStore.activateView("resources", existing.identityKey, index);
      defaultSpaceStore.setResourcesCollapsed(false);
      return;
    }
  }

  let candidateFilePath: string | null = null;
  if (workspaceRoot) {
    const entriesResult = appAtomRegistry.get(
      projectEnvironment.listEntries({
        environmentId: projectRef.environmentId,
        input: { cwd: workspaceRoot },
      }),
    );
    if (AsyncResult.isSuccess(entriesResult)) {
      const firstFile = entriesResult.value.entries.find((entry) => entry.kind === "file");
      if (firstFile) candidateFilePath = firstFile.path;
    }
  }

  const decodedFileRef =
    candidateFilePath !== null
      ? decodeFileResourceRef({
          kind: "file",
          projectId: projectRef.projectId,
          path: candidateFilePath,
        })
      : null;

  const fileResource: FileResourceRef =
    decodedFileRef?._tag === "Some"
      ? decodedFileRef.value
      : {
          kind: "file",
          projectId: projectRef.projectId,
          path: "README.md",
        };

  if (!defaultSpaceStore.addViewToResources(fileResource)) {
    defaultSpaceStore.addViewToResources({
      kind: "git",
      projectId: projectRef.projectId,
    });
  }
}

function resolveActivationThreadId(
  projectRef: ScopedProjectRef,
  domainState: ReturnType<typeof useExodusDomainProjection>["state"],
): ThreadId {
  const shells = readThreadShells();
  const projectShell = shells.find(
    (shell) =>
      shell.environmentId === projectRef.environmentId && shell.projectId === projectRef.projectId,
  );
  if (projectShell) return projectShell.id;

  for (const bot of selectActiveBots(domainState)) {
    const binding = selectMainBindingForBot(domainState, bot.botId);
    if (binding?.threadId) return binding.threadId;
  }

  const envShell = shells.find((shell) => shell.environmentId === projectRef.environmentId);
  if (envShell) return envShell.id;

  return newThreadId();
}

/**
 * Opens a folder on this computer as a project in this computer's environment: an
 * existing project opens (and unarchives), a new one is added. Used by `t3 <dir>`
 * activations and folders dropped on the sidebar. `ready` is false until that
 * environment's projects have loaded, so a known folder is not added twice.
 */
export function useOpenLocalWorkspace() {
  const localEnvironment = useEnvironment(useAtomValue(localEnvironmentIdAtom));
  const domainProjection = useExodusDomainProjection(localEnvironment?.environmentId ?? null, [
    "bots",
    "conversations",
    "currentBindings",
    "bindings",
  ]);
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const updateProject = useOrchestrationCommand(projectEnvironment.update, {
    label: "project unarchive",
  });
  const shellHasSnapshot = useEnvironmentShellHasSnapshot(localEnvironment?.environmentId ?? null);
  const ready =
    localEnvironment?.connection.phase === "connected" &&
    localEnvironment.serverConfig !== null &&
    shellHasSnapshot;

  const open = (request: DesktopAppActivationRequest) =>
    handleDesktopAppActivationRequest(request, {
      getTarget: () => {
        if (
          localEnvironment?.connection.phase !== "connected" ||
          localEnvironment.serverConfig === null
        ) {
          return null;
        }
        return {
          environmentId: localEnvironment.environmentId,
          platform: localEnvironment.serverConfig.environment.platform.os,
        };
      },
      findProject: (environmentId, workspaceRoot) =>
        findProjectByPath(
          readProjects().filter((project) => project.environmentId === environmentId),
          workspaceRoot,
        ) ?? null,
      createProject: async (environmentId, workspaceRoot): Promise<ProjectId> => {
        const projectId = newProjectId();
        const result = await createProject({
          environmentId,
          input: {
            projectId,
            title: inferProjectTitleFromPath(workspaceRoot),
            workspaceRoot,
            createWorkspaceRootIfMissing: false,
            defaultModelSelection: null,
          },
        });
        if (result._tag === "Failure") {
          const error = squashAtomCommandFailure(result);
          throw error instanceof Error
            ? error
            : new Error(m(msg("T3 Code could not add the project.")));
        }
        return projectId;
      },
      waitForProject: async (projectRef) => {
        await waitForProject(projectRef);
      },
      openThread: async (projectRef) => {
        const project = readProjects().find(
          (candidate) =>
            candidate.environmentId === projectRef.environmentId &&
            candidate.id === projectRef.projectId,
        );
        // Opening an archived project's folder again brings the project back.
        if (project?.archivedAt != null) {
          void updateProject({
            environmentId: projectRef.environmentId,
            input: { projectId: projectRef.projectId, archived: false },
          }).then((result) => {
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add({
                type: "error",
                title: m(msg("Failed to unarchive project")),
                description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
              });
            }
          });
        }
        focusOrOpenProjectFiles(projectRef, project?.workspaceRoot ?? null);
        return { threadId: resolveActivationThreadId(projectRef, domainProjection.state) };
      },
    });

  return { ready, open };
}

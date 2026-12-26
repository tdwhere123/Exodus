import { createWorkspaceMonitoringCommands } from "@exodus/client-runtime/observation";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import type { HostResourcesSnapshot } from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, msg, useMessages } from "gt-react";
import { useContext } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { useObservationSourceCatalog } from "~/domains/environment/observation/observationQueries";
import { useEnvironmentScope } from "~/environments/access";
import { useProjects } from "~/environments/entities";
import {
  readPrimaryEnvironmentId,
  usePrimaryEnvironmentId,
  useEnvironment,
} from "~/environments/environments";
import { useExodusDispatchCommand, useExodusObservationProjection } from "~/environments/exodus";
import { useAtomCommand } from "~/rpc/atomHooks";
import { SpaceStoreContext } from "~/space/spaceStore";
import { InlineButton } from "~/ui/primitives/button";
import { WORKSPACE_FILES_SOURCE_KIND } from "../sources/subscriptionSourceConfig";
import { WorkspaceWatchActions } from "./WorkspaceWatchActions";
import { LocalWorkspaceMonitoring } from "./LocalWorkspaceMonitoring";
import { HostMonitoringTrend } from "./HostMonitoringTrend";
import { hostWatchSample, type WorkspaceWatchPorts } from "./workspaceWatchModel";

const { listFolders, preview, watchStatus } =
  createWorkspaceMonitoringCommands(connectionAtomRuntime);

const SILENT = { reportFailure: false, reportDefect: false } as const;

/** Only settings' selected Host is a valid scope; never fall back to the browser's machine. */
export function WorkspaceMonitoringSettings({
  environmentId,
  onOpenHostDiagnostics,
  onOpenView,
  hostSnapshot,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly onOpenHostDiagnostics: () => void;
  readonly onOpenView: () => void;
  readonly hostSnapshot: HostResourcesSnapshot | null;
}) {
  const t = useMessages();
  const store = useContext(SpaceStoreContext);
  const primary = usePrimaryEnvironmentId();
  const host = useEnvironment(environmentId);
  const connected = host?.connection.phase === "connected";
  const liveId = connected ? environmentId : null;
  const readable = useEnvironmentScope(liveId, AuthOrchestrationReadScope);
  const files = useEnvironmentScope(liveId, AuthFilesystemReadScope);
  const operate = useEnvironmentScope(liveId, AuthOrchestrationOperateScope);
  const observation = useExodusObservationProjection(readable ? liveId : null, undefined, [
    "subscriptions",
    "events",
  ]);
  const sourceCatalog = useObservationSourceCatalog(readable, liveId);
  const allProjects = useProjects();
  const projects =
    liveId === null
      ? []
      : allProjects
          .filter((project) => project.environmentId === liveId && project.isScratch !== true)
          .map(({ id, title }) => ({ id, title }));
  const runList = useAtomCommand(listFolders, SILENT);
  const runPreview = useAtomCommand(preview, SILENT);
  const runStatus = useAtomCommand(watchStatus, SILENT);
  const dispatch = useExodusDispatchCommand(SILENT);
  const ports: WorkspaceWatchPorts | null =
    liveId !== null && readable
      ? {
          listFolders: async (projectId, signal) => {
            const result = await runList(
              { environmentId: liveId, input: { projectId } },
              { signal },
            );
            if (result._tag === "Failure")
              throw new Error("The Host could not list managed folders.");
            return result.value.folders;
          },
          preview: async (input, signal) => {
            const result = await runPreview({ environmentId: liveId, input }, { signal });
            if (result._tag === "Failure") throw new Error("The Host could not verify the path.");
            return result.value;
          },
          status: async (subscriptionId, signal) => {
            const result = await runStatus(
              { environmentId: liveId, input: { subscriptionId } },
              { signal },
            );
            if (result._tag === "Failure")
              throw new Error("The Host could not read the listener status.");
            return result.value;
          },
          dispatch: (envelope) => dispatch(liveId, envelope),
        }
      : null;
  const platform = host?.serverConfig?.environment.platform;
  const os =
    platform?.os === "darwin"
      ? "macOS"
      : platform?.os === "windows"
        ? "Windows"
        : platform?.os === "linux"
          ? "Linux"
          : null;
  const readiness =
    ports && observation.status === "ready"
      ? "ready"
      : ports && observation.status === "syncing"
        ? "syncing"
        : ports && observation.status === "loading"
          ? "loading"
          : "unavailable";

  function openView(...args: Parameters<typeof store.openResourceInTemporaryLayer>) {
    if (liveId === null || liveId !== readPrimaryEnvironmentId()) return false;
    const opened = store.openResourceInTemporaryLayer(...args);
    if (opened) onOpenView();
    return opened;
  }

  return (
    <LocalWorkspaceMonitoring
      key={`${environmentId ?? ""}:${Boolean(ports)}`}
      host={{
        label: host?.label ?? t(msg("No Host connected")),
        platform:
          os && platform?.arch && platform.arch !== "other" ? `${os} · ${platform.arch}` : os,
        sample: liveId === null ? null : hostWatchSample(hostSnapshot),
      }}
      readiness={readiness}
      resourceTrendSlot={
        <HostMonitoringTrend
          key={liveId}
          environmentId={liveId}
          hostSnapshot={liveId !== null ? hostSnapshot : null}
        />
      }
      diagnosticsSlot={
        <InlineButton onClick={onOpenHostDiagnostics}>
          <T>Open Host diagnostics</T>
        </InlineButton>
      }
      canConfigure={
        files &&
        operate &&
        sourceCatalog.status === "ready" &&
        sourceCatalog.sources?.some((source) => source.kind === WORKSPACE_FILES_SOURCE_KIND) ===
          true
      }
      projects={projects}
      subscriptions={ports ? Object.values(observation.state.subscriptions) : []}
      events={ports ? Object.values(observation.state.events) : []}
      ports={ports}
      renderActions={
        liveId !== null && liveId === primary
          ? (subscription) => (
              <WorkspaceWatchActions
                key={JSON.stringify([liveId, subscription.subscriptionId, subscription.version])}
                subscription={subscription}
              />
            )
          : undefined
      }
      openSource={(subscriptionId, event) =>
        openView(
          {
            kind: "observation",
            subscriptionId,
            ...(event ? { eventId: event.eventId } : {}),
          },
          { container: "resources" },
        )
      }
      openActivity={(subscriptionId) =>
        openView(
          {
            kind: "activity-feed",
            filter: { subscriptionId },
          },
          { container: "activity" },
        )
      }
    />
  );
}

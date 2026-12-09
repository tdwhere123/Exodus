import { AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import type { EnvironmentId, ThreadId } from "@exodus/contracts/protocol/identity";
import type { DeviceResourceRef } from "@exodus/contracts/protocol/resource-ref";
import type { DeviceControlEntry, DeviceId, DeviceServiceState } from "@exodus/contracts/workspace";
import { T, useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";

import { useActiveInteractionTarget } from "~/domains/interaction/target/useInteractionTarget";
import { ensureLocalApi } from "~/host/localApi";
import { authEnvironment } from "~/state/auth";
import { useExodusDomainProjection } from "~/state/exodus";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { AiOperationTakeoverBar } from "~/domains/files/writer-status/FileWriterBanner";
import { Button } from "~/ui/primitives/button";
import { useDeviceControlSnapshot, workspaceCollaboration } from "~/state/workspace/collaboration";
import { resolveCandidateThreadIds } from "../preview/previewSessionAdapter";
import {
  currentConnectionSessionId,
  deviceControlOffers,
  deviceControlPhase,
  findDeviceControlEntry,
  preferredControlEntry,
} from "./deviceTakeover";
import { DeviceHostReadiness, DeviceStateNotice } from "./DeviceHostReadiness";
import { DeviceStreamSurface } from "./DeviceStreamSurface";
import { deviceEnvironment, useDeviceOperation, useDeviceState } from "./deviceRuntime";

const quiet = { reportFailure: false };
const noThreads = [] as const;

function DeviceDetails({
  environmentId,
  resource,
  canOperate,
}: {
  readonly environmentId: EnvironmentId;
  readonly resource: DeviceResourceRef;
  readonly canOperate: boolean;
}) {
  const messages = useMessages();
  const { hostId, deviceId } = resource;
  const detail = useEnvironmentQuery(
    deviceEnvironment.detailQuery({ environmentId, input: { hostId, deviceId } }),
    messages,
  );
  const action = useAtomCommand(deviceEnvironment.action, quiet);
  const operation = useDeviceOperation();
  const data = detail.isSuccess ? detail.data : null;
  const app = data?.foregroundApp;
  const appearance = data?.settings.appearance;
  return (
    <section className="space-y-2" aria-label={messages("Device details")}>
      <Button
        size="sm"
        variant="secondary"
        disabled={detail.isPending || operation.pending}
        onClick={detail.refresh}
      >
        <T>Refresh details</T>
      </Button>
      {detail.isPending && (
        <p role="status">
          <T>Reading device details…</T>
        </p>
      )}
      {(detail.error || operation.error) && <p role="alert">{operation.error ?? detail.error}</p>}
      {data && (
        <dl className="space-y-1">
          <dt>
            <T>Foreground app</T>
          </dt>
          <dd>{app?.name ?? app?.id ?? <T>Unavailable</T>}</dd>
          <dt>
            <T>Appearance</T>
          </dt>
          <dd>
            {appearance === "dark" ? (
              <T>Dark</T>
            ) : appearance === "light" ? (
              <T>Light</T>
            ) : (
              <T>Unavailable</T>
            )}
          </dd>
        </dl>
      )}
      {canOperate && appearance && (
        <Button
          size="sm"
          variant="secondary"
          disabled={operation.pending || detail.isPending}
          onClick={() => {
            void operation.run(
              () =>
                action({
                  environmentId,
                  input: {
                    hostId,
                    deviceId,
                    type: "setAppearance",
                    value: appearance === "dark" ? "light" : "dark",
                  },
                }),
              detail.refresh,
            );
          }}
        >
          {appearance === "dark" ? <T>Use light appearance</T> : <T>Use dark appearance</T>}
        </Button>
      )}
    </section>
  );
}

function resolveDeviceSelection(
  state: DeviceServiceState,
  resource: DeviceResourceRef,
  resolvedId: DeviceId | null,
  selectedThread: string,
  threadId: ThreadId | undefined,
) {
  const hostId = resource.hostId;
  const resolvedDeviceIsLive =
    resolvedId !== null &&
    (state.sessions.some((entry) => entry.hostId === hostId && entry.deviceId === resolvedId) ||
      state.devices.some(
        (entry) => entry.hostId === hostId && entry.id === resolvedId && entry.booted,
      ));
  const deviceId = resolvedDeviceIsLive ? resolvedId : resource.deviceId;
  const host = state.hosts.find((entry) => entry.id === hostId);
  const hostStatus = state.hostStatuses[hostId];
  const device = state.devices.find((entry) => entry.hostId === hostId && entry.id === deviceId);
  const sessions = state.sessions.filter(
    (entry) => entry.hostId === hostId && entry.deviceId === deviceId,
  );
  const session =
    sessions.find((entry) => entry.threadId === selectedThread) ??
    sessions.find((entry) => entry.threadId === threadId) ??
    (sessions.length === 1 ? sessions[0] : undefined);
  const booting = state.bootingDevices?.some(
    (entry) => entry.hostId === hostId && entry.id === deviceId,
  );
  const platform = device?.platform ?? session?.platform;
  const available =
    host?.platforms.some((entry) => entry.platform === platform && entry.available) ?? false;
  const complete =
    platform !== undefined &&
    !hostStatus?.incompletePlatforms?.includes(platform) &&
    !(platform === "android" && hostStatus?.androidDiscoveryIncomplete);
  const ready = state.hostStatus !== "disabled" && hostStatus?.status === "ready" && available;
  const machine = host?.kind === "local" || host?.kind === "ssh";
  const usable = ready && complete && !booting;

  return {
    hostId,
    deviceId,
    host,
    device,
    sessions,
    session,
    booting,
    platform,
    complete,
    ready,
    machine,
    usable,
  };
}

function useDeviceControls({
  environmentId,
  resource,
  state,
}: {
  readonly environmentId: EnvironmentId;
  readonly resource: DeviceResourceRef;
  readonly state: DeviceServiceState;
}) {
  const gt = useGT();
  const projection = useExodusDomainProjection(environmentId);
  const interaction = useActiveInteractionTarget();
  const threadId = resolveCandidateThreadIds({
    environmentId,
    domainState: projection.state,
    activeConversationId: interaction?.conversationId ?? null,
    quietThreadShells: noThreads,
  })[0];
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [resolvedId, setResolvedId] = useState<DeviceId | null>(null);
  const [selectedThread, setSelectedThread] = useState("");
  const {
    hostId,
    deviceId,
    host,
    device,
    sessions,
    session,
    booting,
    platform,
    complete,
    ready,
    machine,
    usable,
  } = resolveDeviceSelection(state, resource, resolvedId, selectedThread, threadId);
  const target = { hostId, deviceId };
  const operation = useDeviceOperation();
  const open = useAtomCommand(deviceEnvironment.open, quiet);
  const close = useAtomCommand(deviceEnvironment.close, quiet);
  const shutdown = useAtomCommand(deviceEnvironment.shutdown, quiet);
  const list = useAtomCommand(deviceEnvironment.list, quiet);
  const canStart = canOperate && usable && threadId && device && !session;
  const canStop =
    canOperate &&
    usable &&
    platform &&
    (device?.booted || session) &&
    !(machine && device?.physical);
  const canStream = usable && session && device?.booted !== false;

  return {
    host,
    device,
    deviceId,
    sessions,
    session,
    canOperate,
    ready,
    complete,
    usable,
    booting,
    threadId,
    canStream,
    machine,
    operation,
    setSelectedThread,
    refresh: () => void operation.run(() => list({ environmentId, input: {} })),
    openSession: canStart
      ? () =>
          void operation.run(
            () =>
              open({ environmentId, input: { ...target, platform: device.platform, threadId } }),
            (result) => {
              setResolvedId(result.deviceId === resource.deviceId ? null : result.deviceId);
              setSelectedThread(result.threadId);
            },
          )
      : null,
    closeSession:
      session && canOperate
        ? () =>
            void operation.run(() =>
              close({
                environmentId,
                input: { ...target, threadId: session.threadId, shutdown: false },
              }),
            )
        : null,
    powerOff: canStop
      ? () =>
          void operation.run(async () =>
            (await ensureLocalApi().dialogs.confirm(
              gt("Power off {device}? This ends all sessions for this device.", {
                device: device?.name ?? deviceId,
              }),
              { variant: "destructive" },
            ))
              ? shutdown({ environmentId, input: { ...target, platform } })
              : null,
          )
      : null,
  };
}

function DeviceSessionActions({
  controls,
}: {
  readonly controls: ReturnType<typeof useDeviceControls>;
}) {
  const { operation, refresh, openSession, closeSession, powerOff } = controls;
  return (
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="secondary" disabled={operation.pending} onClick={refresh}>
        <T>Refresh devices</T>
      </Button>
      {openSession && (
        <Button size="sm" variant="secondary" disabled={operation.pending} onClick={openSession}>
          <T>Open session</T>
        </Button>
      )}
      {closeSession && (
        <Button
          size="sm"
          variant="secondary"
          disabled={operation.pending || !controls.ready}
          onClick={closeSession}
        >
          <T>Close session</T>
        </Button>
      )}
      {powerOff && (
        <Button
          size="sm"
          variant="ghost-destructive"
          disabled={operation.pending}
          onClick={powerOff}
        >
          <T>Power off device</T>
        </Button>
      )}
    </div>
  );
}

function DeviceControlStatus({
  canOperate,
  ready,
  complete,
  booting,
}: {
  readonly canOperate: boolean;
  readonly ready: boolean;
  readonly complete: boolean;
  readonly booting: boolean | undefined;
}) {
  return (
    <>
      {!canOperate && (
        <p role="status">
          <T>This connection lacks permission to operate devices.</T>
        </p>
      )}
      {ready && !complete && (
        <p role="status">
          <T>Device discovery is incomplete. Refresh the inventory before operating this device.</T>
        </p>
      )}
      {booting && (
        <p role="status">
          <T>Device is starting…</T>
        </p>
      )}
    </>
  );
}

function DeviceControls({
  environmentId,
  resource,
  state,
}: {
  readonly environmentId: EnvironmentId;
  readonly resource: DeviceResourceRef;
  readonly state: DeviceServiceState;
}) {
  const gt = useGT();
  const controlSnapshot = useDeviceControlSnapshot(environmentId);
  const access = useEnvironmentQuery(authEnvironment.accessChanges({ environmentId, input: null }));
  const selfSessionId = currentConnectionSessionId(
    access.data?.type === "snapshot" ? access.data.payload.clientSessions : null,
  );
  const takeControl = useAtomCommand(workspaceCollaboration.takeDeviceControl, {
    reportFailure: true,
  });
  const releaseControl = useAtomCommand(workspaceCollaboration.releaseDeviceControl, {
    reportFailure: true,
  });
  const requestPendingRef = useRef(false);
  const [requestPending, setRequestPending] = useState(false);
  const [confirmedSelfId, setConfirmedSelfId] = useState<string | null>(null);
  const [commandEntry, setCommandEntry] = useState<DeviceControlEntry | null>(null);
  const controls = useDeviceControls({ environmentId, resource, state });
  const {
    host,
    device,
    deviceId,
    sessions,
    session,
    canOperate,
    ready,
    complete,
    usable,
    booting,
    threadId,
    canStream,
    machine,
    operation,
    setSelectedThread,
  } = controls;
  const matchingCommand =
    commandEntry?.deviceId === deviceId &&
    (resource.hostId == null ||
      commandEntry.hostId == null ||
      commandEntry.hostId === resource.hostId)
      ? commandEntry
      : null;
  const controlEntry = preferredControlEntry(
    findDeviceControlEntry(controlSnapshot?.devices, deviceId, resource.hostId),
    matchingCommand,
  );
  const controlPhase = deviceControlPhase({
    snapshotKnown: controlSnapshot !== null || matchingCommand !== null,
    selfSessionId: selfSessionId ?? confirmedSelfId,
    entry: controlEntry,
    ...(controlSnapshot?.handoff === undefined ? {} : { snapshotHandoff: controlSnapshot.handoff }),
    requestPending,
  });
  const offers = deviceControlOffers(controlPhase, requestPending);
  const controlTarget = {
    deviceId,
    ...(resource.hostId === undefined ? {} : { hostId: resource.hostId }),
  };
  const requestControl = () => {
    if (requestPendingRef.current || (controlPhase !== "agent" && controlPhase !== "cleanup"))
      return;
    requestPendingRef.current = true;
    setRequestPending(true);
    void takeControl({ environmentId, input: controlTarget }).then((result) => {
      requestPendingRef.current = false;
      setRequestPending(false);
      if (result._tag !== "Success") return;
      const entry = findDeviceControlEntry(result.value.devices, deviceId, resource.hostId);
      if (entry?.controllerId) setConfirmedSelfId(entry.controllerId);
      setCommandEntry(entry);
    });
  };
  const releaseSeat = () => {
    if (requestPendingRef.current || (!offers.release && !offers.cancelHandoff)) return;
    requestPendingRef.current = true;
    setRequestPending(true);
    void releaseControl({ environmentId, input: controlTarget }).then((result) => {
      requestPendingRef.current = false;
      setRequestPending(false);
      if (result._tag !== "Success") return;
      setCommandEntry(findDeviceControlEntry(result.value.devices, deviceId, resource.hostId));
    });
  };
  return (
    <>
      {host ? (
        <DeviceHostReadiness host={host} state={state} />
      ) : (
        <p>
          <T>This device host is unavailable. Check Device hosts in Settings.</T>
        </p>
      )}
      {device ? (
        <p>
          {device.name} · {device.version} ·{" "}
          {device.physical ? <T>Physical device</T> : <T>Simulator or emulator</T>}
        </p>
      ) : (
        !session && (
          <p>
            <T>
              This device is missing from the current inventory. Refresh devices and check the host
              toolchain.
            </T>
          </p>
        )
      )}
      <DeviceControlStatus
        canOperate={canOperate}
        ready={ready}
        complete={complete}
        booting={booting}
      />
      {sessions.length > 1 && (
        <label className="flex flex-wrap items-center gap-2">
          <T>Session conversation</T>
          <select
            className="rounded border border-border bg-background px-2 py-1"
            value={session?.threadId ?? ""}
            onChange={(event) => setSelectedThread(event.currentTarget.value)}
          >
            <option value="">{gt("Choose a session")}</option>
            {sessions.map((entry) => (
              <option key={entry.threadId} value={entry.threadId}>
                {entry.threadId}
              </option>
            ))}
          </select>
        </label>
      )}
      <DeviceSessionActions controls={controls} />
      {canOperate && usable && device && !sessions.length && !threadId && (
        <p>
          <T>Open a conversation with an active runtime before starting a device session.</T>
        </p>
      )}
      {host?.kind === "eas" && !session && (
        <p>
          <T>Expo simulator sessions may incur charges on the Expo account.</T>
        </p>
      )}
      {operation.pending && (
        <p role="status">
          <T>Waiting for the device host…</T>
        </p>
      )}
      {operation.error && <p role="alert">{operation.error}</p>}
      {controlPhase !== "unknown" && (
        <AiOperationTakeoverBar
          surface="device"
          phase={controlPhase}
          {...(offers.take && canOperate ? { onTake: requestControl } : {})}
          {...(offers.release && canOperate ? { onRelease: releaseSeat } : {})}
          {...(offers.retryCleanup && canOperate ? { onRetryCleanup: requestControl } : {})}
          {...(offers.cancelHandoff && canOperate ? { onCancelHandoff: releaseSeat } : {})}
        />
      )}
      {canStream && session && (
        <DeviceStreamSurface
          key={JSON.stringify([session.threadId, session.deviceId, session.openedAt, canOperate])}
          environmentId={environmentId}
          session={session}
          hubBasePath={state.hubBasePath}
          canOperate={canOperate}
          serveSimOnly={host?.kind === "simlock"}
          {...(canOperate ? { onHumanIntent: requestControl } : {})}
        />
      )}
      {usable && machine && device?.booted && (
        <DeviceDetails
          environmentId={environmentId}
          resource={{ ...resource, deviceId }}
          canOperate={canOperate && !!session}
        />
      )}
    </>
  );
}

export function DeviceWorkbench({
  environmentId,
  resource,
}: {
  readonly environmentId: EnvironmentId;
  readonly resource: DeviceResourceRef;
}) {
  const query = useDeviceState(environmentId);
  return query.state ? (
    <DeviceControls environmentId={environmentId} resource={resource} state={query.state} />
  ) : (
    <DeviceStateNotice {...query} />
  );
}

import { ArrowClockwise, CursorClick, Eye, Play, Stop, DotsThree } from "~/ui/icons";
import { SpaceStoreContext } from "~/space/spaceStore";
import { DeviceButton } from "./DeviceContainerView";
import { DeviceDevelopment } from "./DeviceDevelopment";
import { AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import type { EnvironmentId, ThreadId } from "@exodus/contracts/protocol/identity";
import type { DeviceResourceRef } from "@exodus/contracts/protocol/resource-ref";
import type { DeviceControlEntry, DeviceId, DeviceServiceState } from "@exodus/contracts/workspace";
import { T, useGT, useMessages } from "gt-react";
import { useContext, useRef, useState } from "react";

import { useActiveInteractionTarget } from "~/domains/interaction/target/useInteractionTarget";
import { ensureLocalApi } from "~/host/localApi";
import { authEnvironment } from "~/environments/access";
import { useExodusDomainProjection } from "~/environments/exodus";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import { useEnvironmentScope } from "~/environments/access";
import { useAtomCommand } from "~/rpc/atomHooks";
import { AiOperationTakeoverBar } from "~/domains/files/writer-status/FileWriterBanner";
import { Button } from "~/ui/primitives/button";
import {
  useDeviceControlSnapshot,
  workspaceCollaboration,
} from "~/environments/workspace/collaboration";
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
        <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1.5 text-(length:--ex-text-caption)">
          <dt className="text-(color:--ex-text-muted)">
            <T>Foreground app</T>
          </dt>
          <dd className="min-w-0 wrap-anywhere">{app?.name ?? app?.id ?? <T>Unavailable</T>}</dd>
          <dt className="text-(color:--ex-text-muted)">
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

function resolveDeviceSessionLabel(
  domainState: ReturnType<typeof useExodusDomainProjection>["state"],
  threadId: ThreadId,
): string {
  const fork = Object.values(domainState.forks ?? {}).find((entry) => entry.threadId === threadId);
  if (fork?.title) return fork.title;
  const binding = Object.values(domainState.bindings ?? {}).find(
    (entry) => entry.threadId === threadId,
  );
  if (!binding) return threadId;
  const botName = domainState.bots?.[binding.botId]?.name;
  const conversation = binding.conversationId
    ? domainState.conversations?.[binding.conversationId]
    : undefined;
  if (conversation?.kind === "room") {
    const roomName = domainState.rooms?.[conversation.roomId]?.name;
    if (roomName && botName) return `${roomName} · ${botName}`;
    if (roomName) return roomName;
  }
  return botName ?? threadId;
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
  const projection = useExodusDomainProjection(environmentId, [
    "bots",
    "conversations",
    "bindings",
    "currentBindings",
    "rooms",
    "roomMembers",
    "forks",
  ]);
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
  const action = useAtomCommand(deviceEnvironment.action, quiet);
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
    domainState: projection.state,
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
    rotate: (landscape: boolean) =>
      void operation.run(async () =>
        (await ensureLocalApi().dialogs.confirm(
          gt("Rotate this Android device? This changes its system rotation settings."),
        ))
          ? action({
              environmentId,
              input: {
                ...target,
                type: "setOrientation",
                value: landscape ? "portrait" : "landscape_left",
              },
            })
          : null,
      ),
    refresh: () =>
      void operation.run(async () => {
        if (!canOperate) return list({ environmentId, input: { inspectOnly: true } });
        if (
          state.hosts.some((h) => !h.hubInstalled) &&
          !(await ensureLocalApi().dialogs.confirm(
            gt(
              "Discover devices? Missing device hub tools may be downloaded and started on configured hosts.",
            ),
          ))
        )
          return null;
        return list({ environmentId, input: {} });
      }),
    openSession: canStart
      ? () =>
          void operation.run(
            async () =>
              device.booted ||
              (await ensureLocalApi().dialogs.confirm(
                gt("Start {device} and open its screen?", { device: device.name }),
              ))
                ? open({ environmentId, input: { ...target, platform: device.platform, threadId } })
                : null,
            (result) => {
              setResolvedId(result.deviceId === resource.deviceId ? null : result.deviceId);
              setSelectedThread(result.threadId);
            },
          )
      : null,
    closeSession:
      session && canOperate
        ? () =>
            void operation.run(async () =>
              (await ensureLocalApi().dialogs.confirm(
                gt("End this screen session? The device and apps will keep running."),
              ))
                ? close({
                    environmentId,
                    input: { ...target, threadId: session.threadId, shutdown: false },
                  })
                : null,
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
        <p role="status" className="text-(length:--ex-text-caption) text-(color:--ex-text-muted)">
          <T>This connection lacks permission to operate devices.</T>
        </p>
      )}
      {ready && !complete && (
        <p role="status" className="text-(length:--ex-text-caption) text-(color:--ex-text-muted)">
          <T>Device discovery is incomplete. Refresh the inventory before operating this device.</T>
        </p>
      )}
      {booting && (
        <p role="status" className="text-(length:--ex-text-caption) text-(color:--ex-text-muted)">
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
  const spaceStore = useContext(SpaceStoreContext);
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
  const [drawer, setDrawer] = useState<"details" | "development" | null>(null);
  const [manualSeat, setManualSeat] = useState<{ epoch: number; session: string } | null>(null);
  const requestPendingRef = useRef(false);
  const [requestPending, setRequestPending] = useState(false);
  const [commandEntry, setCommandEntry] = useState<DeviceControlEntry | null>(null);
  const controls = useDeviceControls({ environmentId, resource, state });
  const {
    domainState,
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
  const sessionKey = JSON.stringify([deviceId, session?.threadId, session?.openedAt]);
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
    selfSessionId,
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
      if (entry?.controllerId) {
        setManualSeat({ epoch: entry.epoch, session: sessionKey });
      }
      setCommandEntry(entry);
    });
  };
  const releaseSeat = () => {
    if (requestPendingRef.current || (!offers.release && !offers.cancelHandoff)) return;
    requestPendingRef.current = true;
    setRequestPending(true);
    setManualSeat(null);
    void releaseControl({ environmentId, input: controlTarget }).then((result) => {
      requestPendingRef.current = false;
      setRequestPending(false);
      if (result._tag !== "Success") return;
      setCommandEntry(findDeviceControlEntry(result.value.devices, deviceId, resource.hostId));
    });
  };
  const manual =
    canOperate &&
    controlSnapshot !== null &&
    controlPhase === "you" &&
    manualSeat?.session === sessionKey &&
    controlEntry?.epoch === manualSeat.epoch &&
    !requestPending;
  const identity = JSON.stringify([resource.hostId, deviceId]);
  const choices = state.devices.map((d) => ({ device: d, key: JSON.stringify([d.hostId, d.id]) }));
  return (
    <>
      <div className="flex min-h-8 shrink-0 flex-wrap items-center gap-1 rounded-(--ex-radius-card) bg-(--ex-surface) px-1.5 py-1">
        <select
          aria-label={gt("Choose device")}
          className="min-w-20 max-w-full flex-1 truncate rounded-(--ex-field-radius-sm) border border-transparent bg-(--ex-field-bg) px-2 py-1 font-medium text-(color:--ex-text) outline-none hover:bg-(--ex-field-hover-bg) focus-visible:border-(--ex-focus-rim) focus-visible:bg-(--ex-field-focus-bg) focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--ex-focus-halo)"
          value={identity}
          onChange={(event) => {
            const selected = choices.find((c) => c.key === event.target.value)?.device;
            if (selected)
              spaceStore.openResourceInTemporaryLayer({
                kind: "device",
                hostId: selected.hostId,
                deviceId: selected.id,
              });
          }}
        >
          {!device && <option value={identity}>{deviceId}</option>}
          {choices.map(({ device: d, key }) => (
            <option key={key} value={key}>
              {d.name} · {d.version} ·{" "}
              {state.hosts.find((h) => h.id === d.hostId)?.label ?? d.hostId}
            </option>
          ))}
        </select>
        {canOperate && machine && (
          <DeviceButton
            icon={Play}
            label={gt("Development environment")}
            active={drawer === "development"}
            onClick={() => setDrawer(drawer === "development" ? null : "development")}
          />
        )}
        {canOperate && selfSessionId && (offers.release || (canStream && offers.take)) && (
          <DeviceButton
            label={offers.release ? gt("Exit manual control") : gt("Start manual control")}
            icon={offers.release ? Eye : CursorClick}
            active={manual}
            onClick={offers.release ? releaseSeat : requestControl}
          />
        )}
        {controls.closeSession && (
          <DeviceButton
            label={gt("Close session")}
            icon={Stop}
            disabled={operation.pending || !ready}
            onClick={controls.closeSession}
          />
        )}
        <DeviceButton
          label={gt("Refresh devices")}
          icon={ArrowClockwise}
          disabled={operation.pending}
          onClick={controls.refresh}
        />
        {canStream && (
          <DeviceButton
            label={gt("Device details")}
            icon={DotsThree}
            active={drawer === "details"}
            onClick={() => setDrawer(drawer === "details" ? null : "details")}
          />
        )}
      </div>
      {drawer === "development" && canOperate && machine && host && (
        <div className="max-h-[50%] overflow-auto rounded-(--ex-radius-card) bg-(--ex-surface) p-3.5">
          <DeviceDevelopment
            key={JSON.stringify([host.id, session?.openedAt])}
            environmentId={environmentId}
            host={host}
            session={session}
          />
        </div>
      )}
      {(!canStream || drawer === "details") && (
        <div className="space-y-2 overflow-auto rounded-(--ex-radius-card) bg-(--ex-surface) p-3.5">
          {host ? (
            <DeviceHostReadiness host={host} state={state} />
          ) : (
            <p>
              <T>This device host is unavailable. Check Device hosts in Settings.</T>
            </p>
          )}
          {!device && !session && (
            <p>
              <T>
                This device is missing from the current inventory. Refresh devices and check the
                host toolchain.
              </T>
            </p>
          )}
          {usable && machine && device?.booted && (
            <DeviceDetails
              environmentId={environmentId}
              resource={{ ...resource, deviceId }}
              canOperate={canOperate && !!session && !manual}
            />
          )}
          {controls.powerOff && (
            <Button
              size="sm"
              variant="ghost-destructive"
              disabled={operation.pending}
              onClick={controls.powerOff}
            >
              <T>Power off device</T>
            </Button>
          )}
        </div>
      )}
      <DeviceControlStatus
        canOperate={canOperate}
        ready={ready}
        complete={complete}
        booting={booting}
      />
      {sessions.length > 1 && (
        <label className="flex flex-wrap items-center gap-2 rounded-(--ex-radius-card) bg-(--ex-surface) px-3 py-2 text-(length:--ex-text-caption)">
          <span className="text-(color:--ex-text-muted)">
            <T>Session conversation</T>
          </span>
          <select
            className="min-w-24 flex-1 rounded-(--ex-field-radius-sm) border border-transparent bg-(--ex-field-bg) px-2.5 py-1 text-(color:--ex-text) outline-none hover:bg-(--ex-field-hover-bg) focus-visible:border-(--ex-focus-rim) focus-visible:bg-(--ex-field-focus-bg) focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--ex-focus-halo)"
            value={session?.threadId ?? ""}
            onChange={(event) => setSelectedThread(event.currentTarget.value)}
          >
            <option value="">{gt("Choose a session")}</option>
            {sessions.map((entry) => (
              <option key={entry.threadId} value={entry.threadId}>
                {resolveDeviceSessionLabel(domainState, entry.threadId)}
              </option>
            ))}
          </select>
        </label>
      )}
      {controls.openSession && (
        <Button
          size="sm"
          variant="secondary"
          disabled={operation.pending}
          onClick={controls.openSession}
        >
          <T>Open session</T>
        </Button>
      )}
      {canOperate && usable && device && !sessions.length && !threadId && (
        <p>
          <T>Open a conversation with an active runtime before starting a device session.</T>
        </p>
      )}
      {operation.pending && (
        <p role="status">
          <T>Waiting for the device host…</T>
        </p>
      )}
      {operation.error && <p role="alert">{operation.error}</p>}
      {canStream && !manual && (
        <p className="px-1 text-(length:--ex-text-caption) text-(color:--ex-text-muted)">
          <T>View only</T>
        </p>
      )}
      {controlPhase !== "unknown" && controlPhase !== "agent" && controlPhase !== "you" && (
        <AiOperationTakeoverBar
          surface="device"
          phase={controlPhase}
          {...(offers.retryCleanup && canOperate ? { onRetryCleanup: requestControl } : {})}
          {...(offers.cancelHandoff && canOperate ? { onCancelHandoff: releaseSeat } : {})}
        />
      )}
      {canStream && session && (
        <DeviceStreamSurface
          key={JSON.stringify([session.threadId, session.deviceId, session.openedAt, manual])}
          environmentId={environmentId}
          session={session}
          hubBasePath={state.hubBasePath}
          canOperate={manual}
          rotateAndroid={
            canOperate &&
            machine &&
            session.platform === "android" &&
            controlPhase === "agent" &&
            !operation.pending
              ? controls.rotate
              : undefined
          }
          serveSimOnly={false}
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

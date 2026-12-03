import {
  DeviceHostId,
  DeviceId,
  DeviceHostUnavailableError,
  DeviceOperationError,
  LOCAL_DEVICE_HOST_ID,
  type DeviceConfigureInput,
  type DeviceError,
  type DevicePlatform,
  type DeviceServiceState,
  type DeviceSession,
  type DeviceSummary,
} from "@exodus/contracts/workspace";
import { nodeRuntimeUnavailableMessage } from "@exodus/shared/nodeRuntime";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SynchronizedRef from "effect/SynchronizedRef";
import * as DeviceHost from "../hosts/DeviceHost.ts";
import type * as ServerSettings from "../../../host/settings/serverSettings.ts";

export interface DeviceReadiness extends DeviceHost.DeviceHostReady {
  readonly hostId: DeviceHostId;
}

export interface DeviceAgentReadiness extends DeviceReadiness {
  /** Null when each device has its own daemon; see `DeviceOperations.agentEndpoint`. */
  readonly agentDevice: DeviceHost.AgentDeviceEndpoint | null;
}

export const makeDeviceHostCatalog = (input: {
  readonly hosts: ReadonlyMap<DeviceHostId, DeviceHost.DeviceHost["Service"]>;
  readonly resolveHost: (
    hostId: DeviceHostId | undefined,
  ) => Effect.Effect<DeviceHost.DeviceHost["Service"], DeviceError>;
  readonly hostConfigurationChanged: (
    host: DeviceHost.DeviceHost["Service"],
  ) => DeviceHostUnavailableError;
  readonly readDeviceSettings: Effect.Effect<
    {
      readonly enabled: boolean;
      readonly agentAccessEnabled: boolean;
      readonly onboardingCompleted: boolean;
    },
    DeviceError
  >;
  readonly setHostStatus: (
    hostId: DeviceHostId,
    status: DeviceServiceState["hostStatuses"][string],
  ) => Effect.Effect<DeviceServiceState>;
  readonly publish: (
    update: (state: DeviceServiceState) => DeviceServiceState,
  ) => Effect.Effect<DeviceServiceState>;
  readonly stateRef: SynchronizedRef.SynchronizedRef<{ readonly state: DeviceServiceState }>;
  readonly discoveryDetails: Map<DeviceHostId, string>;
  readonly actionableHostFailure: (error: DeviceHost.DeviceHostError) => string | undefined;
  readonly lifecycleLock: {
    readonly withPermit: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  };
  readonly settings: ServerSettings.ServerSettingsService["Service"];
}) => {
  const {
    hosts,
    resolveHost,
    hostConfigurationChanged,
    readDeviceSettings,
    setHostStatus,
    publish,
    stateRef,
    discoveryDetails,
    actionableHostFailure,
    lifecycleLock,
    settings,
  } = input;

  const readiness = Effect.fn("DeviceService.readiness")(function* (
    hostId: DeviceHostId | undefined = undefined,
  ) {
    const host = yield* resolveHost(hostId);
    if (!(yield* readDeviceSettings).enabled) {
      return yield* new DeviceHostUnavailableError({
        hostId: host.id,
        hostLabel: host.label,
        reason:
          "Device support is off. Enable it in the Device panel before installing or starting device tools.",
      });
    }
    const ready = yield* host
      .ensureReady((status, detail) =>
        setHostStatus(host.id, { status, detail }).pipe(Effect.asVoid),
      )
      .pipe(
        Effect.tapError((error) =>
          setHostStatus(host.id, {
            status: "failed",
            detail:
              (error._tag === "DeviceHostError" && actionableHostFailure(error)) || error.message,
          }),
        ),
        Effect.mapError(
          (error) =>
            new DeviceHostUnavailableError({
              hostId: host.id,
              hostLabel: host.label,
              reason:
                error._tag === "NodeRuntimeUnavailableError"
                  ? nodeRuntimeUnavailableMessage("Local device support")
                  : (actionableHostFailure(error) ?? `Device support failed during ${error.step}.`),
              cause: error,
            }),
        ),
      );
    if (hosts.get(host.id) !== host) return yield* hostConfigurationChanged(host);
    const { state } = yield* SynchronizedRef.get(stateRef);
    if (state.hostStatuses[host.id]?.status !== "ready") {
      yield* setHostStatus(host.id, { status: "ready" });
    }
    return { hostId: host.id, ...ready };
  });
  const lockedReadiness = (hostId?: DeviceHostId) => lifecycleLock.withPermit(readiness(hostId));

  const readinessIfSupported = Effect.fn("DeviceService.readinessIfSupported")(function* (
    hostId: DeviceHostId | undefined = undefined,
  ) {
    if (!(yield* readDeviceSettings).enabled) return null;
    const host = yield* resolveHost(hostId);
    const summary = yield* host.summary;
    if (summary.kind === "local" && !summary.platforms.some((platform) => platform.available))
      return null;
    return yield* lockedReadiness(host.id);
  });

  const agentReadinessIfSupported = Effect.fn("DeviceService.agentReadinessIfSupported")(function* (
    hostId: DeviceHostId | undefined = undefined,
  ) {
    const deviceSettings = yield* readDeviceSettings;
    if (!deviceSettings.enabled || !deviceSettings.agentAccessEnabled) return null;
    const host = yield* resolveHost(hostId);
    const summary = yield* host.summary;
    if (summary.kind === "local" && !summary.platforms.some((platform) => platform.available))
      return null;
    const ready = yield* host
      .ensureAgentReady((phase, detail) =>
        setHostStatus(host.id, { status: phase, detail }).pipe(Effect.asVoid),
      )
      .pipe(
        Effect.tapError((error) =>
          setHostStatus(host.id, {
            status: "failed",
            detail:
              (error._tag === "DeviceHostError" && actionableHostFailure(error)) || error.message,
          }),
        ),
        Effect.mapError(
          (error) =>
            new DeviceHostUnavailableError({
              hostId: host.id,
              hostLabel: host.label,
              reason:
                error._tag === "NodeRuntimeUnavailableError"
                  ? nodeRuntimeUnavailableMessage("Local device support")
                  : error._tag === "DeviceHostTimeoutError"
                    ? `Agent tools did not start within ${error.timeoutMs} ms.`
                    : error._tag === "AgentDeviceStartError"
                      ? error.message
                      : (actionableHostFailure(error) ??
                        `Device support failed during ${error.step}.`),
              cause: error,
            }),
        ),
      );
    const hostSummaries = yield* Effect.forEach(hosts.values(), (candidate) => candidate.summary);
    yield* publish((state) => ({ ...state, hosts: hostSummaries }));
    yield* setHostStatus(host.id, { status: "ready" });
    return { hostId: host.id, ...ready };
  });
  const lockedAgentReadiness = (hostId?: DeviceHostId) =>
    lifecycleLock.withPermit(agentReadinessIfSupported(hostId));

  const currentReadiness = (hostId?: DeviceHostId) =>
    resolveHost(hostId).pipe(
      Effect.flatMap((host) =>
        host.current.pipe(Effect.map((ready) => (ready ? { hostId: host.id, ...ready } : null))),
      ),
      Effect.orElseSucceed(() => null),
    );

  const fetchDevices = Effect.fn("DeviceService.fetchDevices")(function* (ready: DeviceReadiness) {
    const { devices, detail, androidDiscoveryIncomplete, incompletePlatforms } =
      yield* ready.devices.list;
    return {
      devices: devices.map((device): DeviceSummary => ({ ...device, hostId: ready.hostId })),
      detail,
      androidDiscoveryIncomplete,
      incompletePlatforms: incompletePlatforms ?? [],
    };
  });

  const refresh = Effect.fn("DeviceService.refresh")(function* (ready: DeviceReadiness) {
    const host = hosts.get(ready.hostId);
    // A session opened while the listing ran is on a device the listing could
    // not have seen yet; only sessions from before it can be pruned by it.
    const sessionKey = (session: DeviceSession) =>
      `${session.hostId}\u0000${session.deviceId}\u0000${session.threadId}\u0000${session.openedAt}`;
    const before = new Set((yield* SynchronizedRef.get(stateRef)).state.sessions.map(sessionKey));
    const { devices, detail, androidDiscoveryIncomplete, incompletePlatforms } =
      yield* fetchDevices(ready);
    const hostSummaries = yield* Effect.forEach(hosts.values(), (host) => host.summary);
    return yield* lifecycleLock.withPermit(
      Effect.gen(function* () {
        if (!(yield* readDeviceSettings).enabled || !host || hosts.get(ready.hostId) !== host)
          return (yield* SynchronizedRef.get(stateRef)).state;
        if (detail && (incompletePlatforms.length > 0 || androidDiscoveryIncomplete))
          discoveryDetails.set(ready.hostId, detail);
        else discoveryDetails.delete(ready.hostId);
        return yield* publish((state) => ({
          ...state,
          hosts: hostSummaries,
          ...(ready.hostId === LOCAL_DEVICE_HOST_ID ? { hostStatusDetail: detail } : {}),
          devices: [
            ...state.devices.filter(
              (device) =>
                device.hostId !== ready.hostId || incompletePlatforms.includes(device.platform),
            ),
            ...devices.filter((device) => !incompletePlatforms.includes(device.platform)),
          ],
          // A host that ends devices itself (Expo stops sessions at their limits)
          // leaves sessions on devices it no longer lists with nothing to stream.
          // Other hosts can miss a device for one listing, so theirs stay.
          sessions: ready.devices.endsDevices
            ? state.sessions.filter(
                (session) =>
                  session.hostId !== ready.hostId ||
                  !before.has(sessionKey(session)) ||
                  devices.some((device) => device.id === session.deviceId),
              )
            : state.sessions,
          hostStatuses: {
            ...state.hostStatuses,
            [ready.hostId]: {
              status: "ready",
              ...(detail ? { detail } : {}),
              ...(androidDiscoveryIncomplete ? { androidDiscoveryIncomplete } : {}),
              ...(incompletePlatforms.length > 0 ? { incompletePlatforms } : {}),
            },
          },
        }));
      }),
    );
  });

  const list = Effect.gen(function* () {
    if (!(yield* readDeviceSettings).enabled) return (yield* SynchronizedRef.get(stateRef)).state;
    yield* Effect.forEach(
      hosts.values(),
      (host) =>
        Effect.gen(function* () {
          const ready = yield* readinessIfSupported(host.id);
          if (ready) yield* refresh(ready);
        }).pipe(
          Effect.catch((error) =>
            setHostStatus(host.id, {
              status: "failed",
              detail: error._tag === "DeviceHostUnavailableError" ? error.reason : error.message,
            }),
          ),
        ),
      { concurrency: 4 },
    );
    return (yield* SynchronizedRef.get(stateRef)).state;
  }).pipe(Effect.withSpan("DeviceService.list"));

  const inspect = Effect.gen(function* () {
    yield* Effect.forEach(
      hosts.values(),
      (host) =>
        Effect.gen(function* () {
          const result = yield* (host.inspect ?? host.summary).pipe(Effect.result);
          if (hosts.get(host.id) !== host) return;
          if (result._tag === "Failure") {
            yield* publish((state) => ({
              ...state,
              hosts: state.hosts.map((value) =>
                value.id === host.id
                  ? {
                      ...value,
                      toolInspectionError:
                        "Cannot check versions. Reconnect the host and check again. Installed tools have not been changed.",
                    }
                  : value,
              ),
            }));
            return;
          }
          yield* publish((state) => ({
            ...state,
            hosts: state.hosts.map((value) => (value.id === host.id ? result.success : value)),
          }));
        }),
      { concurrency: 4 },
    );
    return (yield* SynchronizedRef.get(stateRef)).state;
  });

  const retryHost = Effect.fn("DeviceService.retryHost")(function* (hostId: DeviceHostId) {
    yield* resolveHost(hostId);
    if (!(yield* readDeviceSettings).enabled) return (yield* SynchronizedRef.get(stateRef)).state;
    yield* Effect.gen(function* () {
      const ready = (yield* lockedAgentReadiness(hostId)) ?? (yield* readinessIfSupported(hostId));
      if (ready) yield* refresh(ready);
    }).pipe(
      Effect.catch((error) =>
        setHostStatus(hostId, {
          status: "failed",
          detail: error._tag === "DeviceHostUnavailableError" ? error.reason : error.message,
        }),
      ),
    );
    return (yield* SynchronizedRef.get(stateRef)).state;
  });

  const configure = Effect.fn("DeviceService.configure")(function* (input: DeviceConfigureInput) {
    const currentSettings = yield* readDeviceSettings;
    const nextEnabled = input.enabled ?? currentSettings.enabled;
    const nextAgentAccess = input.agentAccessEnabled ?? currentSettings.agentAccessEnabled;
    yield* lifecycleLock.withPermit(
      Effect.gen(function* () {
        yield* settings
          .updateSettings({
            ...(input.enabled === undefined ? {} : { enableDeviceSupport: input.enabled }),
            ...(input.agentAccessEnabled === undefined
              ? {}
              : { enableAgentDeviceAccess: input.agentAccessEnabled }),
            ...(input.onboardingCompleted === undefined
              ? {}
              : { deviceOnboardingCompleted: input.onboardingCompleted }),
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new DeviceOperationError({
                  operation: "configure",
                  reason: "settings_failed",
                  cause,
                }),
            ),
          );
        if (!nextEnabled) {
          yield* Effect.forEach(hosts.values(), (host) => host.stop, { discard: true });
        } else if (input.agentAccessEnabled === false) {
          yield* Effect.forEach(hosts.values(), (host) => host.stopAgent, { discard: true });
        }
        yield* publish((state) => ({
          ...state,
          hostStatus: nextEnabled ? "idle" : "disabled",
          hostStatusDetail: undefined,
          hostStatuses: {},
          devices: nextEnabled ? state.devices : [],
          sessions: nextEnabled ? state.sessions : [],
          bootingDevices: nextEnabled ? state.bootingDevices : [],
          agentAccessEnabled: nextAgentAccess,
          onboardingCompleted: input.onboardingCompleted ?? state.onboardingCompleted,
        }));
      }),
    );
    if (nextEnabled && nextAgentAccess && input.agentAccessEnabled === true) {
      yield* lockedAgentReadiness();
    }
    return yield* list;
  });

  return {
    readiness: lockedReadiness,
    readinessIfSupported,
    agentReadinessIfSupported: lockedAgentReadiness,
    currentReadiness,
    fetchDevices,
    refresh,
    list,
    inspect,
    retryHost,
    configure,
  };
};

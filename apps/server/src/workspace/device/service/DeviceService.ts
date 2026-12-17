import { type DevelopmentRequest, type DevelopmentReport } from "./DeviceDevelopment.ts";
import type { DeviceControlSnapshot } from "@exodus/contracts/workspace";
import {
  DeviceHostId,
  DeviceId,
  DeviceControlInterrupted,
  DeviceHostUnavailableError,
  DeviceNotFoundError,
  DeviceOperationError,
  DeviceEasAccountError,
  DeviceSimlockIdentityError,
  LOCAL_DEVICE_HOST_ID,
  type DeviceActionInput,
  type DeviceCloseInput,
  type DeviceConfigureInput,
  type DeviceDetail,
  type DeviceDetailInput,
  type DeviceError,
  type DeviceOpenInput,
  type DeviceServiceState,
  type DeviceSession,
  type DeviceShutdownInput,
  type DeviceSummary,
  type DeviceEasAccount,
  type DeviceEasAccountInput,
  type DeviceSimlockIdentity,
  type DeviceSimlockIdentityInput,
  type SshDeviceHostConfig,
  type DeviceHostSummary,
} from "@exodus/contracts/workspace";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import { SshCommandError } from "@exodus/ssh/errors";
import { DeviceToolchainInstallError } from "./DeviceToolchain.ts";
import { agentDeviceSession } from "../control/AgentDeviceTarget.ts";
import { makeDeviceSessionControl } from "./DeviceSessionControl.ts";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SynchronizedRef from "effect/SynchronizedRef";

import * as ServerSettings from "../../../host/settings/serverSettings.ts";

import * as DeviceHost from "../hosts/DeviceHost.ts";
import * as SshDeviceHost from "../hosts/SshDeviceHost.ts";
import {
  makeDeviceHostCatalog,
  type DeviceAgentReadiness,
  type DeviceReadiness,
} from "./DeviceHostCatalog.ts";
import {
  DeviceHostAmbiguousError,
  DeviceOnOtherHostError,
  makeDeviceSessionOperations,
  type DeviceScreenshot,
} from "./DeviceSessionOperations.ts";

export const DEVICE_HUB_ROUTE_PREFIX = "/api/device-hub";

const isSshCommandError = Schema.is(SshCommandError);

export const sshProbeFailureMessage = (error: DeviceHost.DeviceHostError): string => {
  if (SshDeviceHost.isSshConnectError(error.cause)) return error.cause.message;
  const windows = SshDeviceHost.isSshWindowsHostError(error.cause) ? error.cause : null;
  const cause = windows ? windows.cause : error.cause;
  if (
    !isSshCommandError(cause) ||
    cause.exitCode === null ||
    cause.exitCode < 1 ||
    (cause.exitCode > 254 && cause.exitCode !== 9009)
  )
    return "Could not connect to this host over SSH.";

  // Only the known bootstrap diagnostic is safe to expose as Node guidance.
  if (
    cause.exitCode === 1 &&
    cause.stderr
      .split(/\r?\n/u)
      .some((line) => line.trim() === "Node is missing from the non-interactive SSH PATH")
  )
    return "Connected over SSH, but Node is not on this host's PATH for non-interactive SSH commands.";
  if (windows) return windows.message;

  return `Connected over SSH, but the device host check failed (exit code ${cause.exitCode}).`;
};

const isToolchainInstallError = Schema.is(DeviceToolchainInstallError);

const actionableHostFailure = (error: DeviceHost.DeviceHostError): string | undefined => {
  if (error.step === "probe") return sshProbeFailureMessage(error);
  if (isToolchainInstallError(error.cause) && error.cause.reason === "npm_not_found")
    return error.cause.message;
  return undefined;
};

export type { DeviceReadiness, DeviceAgentReadiness };
export { DeviceHostAmbiguousError, DeviceOnOtherHostError, type DeviceScreenshot };

export class DeviceService extends Context.Service<
  DeviceService,
  {
    readonly testHost: (
      config: SshDeviceHostConfig,
    ) => Effect.Effect<DeviceHostSummary, DeviceError>;
    /** Who an Expo credential signs in as and which Expo projects it can run sessions under. */
    readonly easAccount: (
      input: DeviceEasAccountInput,
    ) => Effect.Effect<DeviceEasAccount, DeviceEasAccountError>;
    /** Who a Simlock agent token is; without a gateway or token, this machine's agent-device's. */
    readonly simlockIdentity: (
      input: DeviceSimlockIdentityInput,
    ) => Effect.Effect<DeviceSimlockIdentity, DeviceSimlockIdentityError>;
    /**
     * The agent-device flags that reach the device: its config and session,
     * and the id agent-device selects it by, which can differ from its id here.
     */
    readonly agentTarget: (input: {
      threadId: ThreadId;
      hostId: DeviceHostId;
      deviceId: DeviceId;
    }) => Effect.Effect<
      {
        readonly agentDeviceId: string | null;
        readonly session: string;
        readonly args: ReadonlyArray<string>;
        readonly installDirectory?: string | undefined;
      },
      DeviceError
    >;
    /**
     * The command agents run for one agent-device session; it is removed when the session ends.
     * None when the session closed before it could be bound.
     */
    readonly agentLauncher: (input: {
      readonly threadId: ThreadId;
      readonly hostId: DeviceHostId;
      readonly deviceId: DeviceId;
      readonly targetArgs: ReadonlyArray<string>;
    }) => Effect.Effect<Option.Option<string>, DeviceError>;
    readonly state: Effect.Effect<DeviceServiceState>;
    readonly subscribe: Effect.Effect<PubSub.Subscription<DeviceServiceState>, never, Scope.Scope>;
    readonly configure: (
      input: DeviceConfigureInput,
    ) => Effect.Effect<DeviceServiceState, DeviceError>;
    readonly develop: (
      request: DevelopmentRequest,
      projects: Effect.Effect<DevelopmentReport["projects"], DeviceError>,
    ) => Effect.Effect<DeviceServiceState, DeviceError>;
    readonly list: Effect.Effect<DeviceServiceState, DeviceError>;
    readonly updateTool: (tool: "hub" | "agent") => Effect.Effect<DeviceServiceState, DeviceError>;
    readonly inspect: Effect.Effect<DeviceServiceState>;
    readonly retryHost: (hostId: DeviceHostId) => Effect.Effect<DeviceServiceState, DeviceError>;
    readonly open: (
      input: DeviceOpenInput,
      context?: DeviceHost.DeviceOpenContext,
    ) => Effect.Effect<DeviceSession, DeviceError>;
    readonly close: (input: DeviceCloseInput) => Effect.Effect<void, DeviceError>;
    readonly shutdown: (input: DeviceShutdownInput) => Effect.Effect<void, DeviceError>;
    readonly detail: (input: DeviceDetailInput) => Effect.Effect<DeviceDetail, DeviceError>;
    readonly action: (
      input: DeviceActionInput,
    ) => Effect.Effect<
      DeviceDetail,
      DeviceError | DeviceHostAmbiguousError | DeviceOnOtherHostError
    >;
    readonly takeControl: (input: {
      readonly viewerId: string;
      readonly deviceId: DeviceId;
      readonly hostId?: DeviceHostId | undefined;
    }) => Effect.Effect<
      DeviceControlSnapshot,
      DeviceError | DeviceHostAmbiguousError | DeviceOnOtherHostError
    >;
    readonly releaseControl: (input: {
      readonly viewerId: string;
      readonly deviceId: DeviceId;
      readonly hostId?: DeviceHostId | undefined;
    }) => Effect.Effect<
      DeviceControlSnapshot,
      DeviceError | DeviceHostAmbiguousError | DeviceOnOtherHostError
    >;
    readonly controlSnapshot: () => DeviceControlSnapshot;
    readonly controlChanges: () => Stream.Stream<DeviceControlSnapshot>;
    readonly screenshot: (input: {
      readonly hostId?: DeviceHostId | undefined;
      readonly deviceId: DeviceId;
    }) => Effect.Effect<DeviceScreenshot, DeviceError>;
    /**
     * The device an id names in the last listing. Ids are unique per host, not across hosts (an
     * Android AVD name can exist on two), so a hostId decides, and without one the id has to be
     * on a single host.
     */
    readonly locateDevice: (input: {
      readonly hostId?: DeviceHostId | undefined;
      readonly deviceId: DeviceId;
    }) => Effect.Effect<
      Option.Option<DeviceSummary>,
      DeviceHostAmbiguousError | DeviceOnOtherHostError
    >;
    /** As `locateDevice`, among the devices a thread has open. */
    readonly locateSession: (input: {
      readonly threadId: ThreadId;
      readonly hostId?: DeviceHostId | undefined;
      readonly deviceId: DeviceId;
    }) => Effect.Effect<
      Option.Option<DeviceSession>,
      DeviceHostAmbiguousError | DeviceOnOtherHostError
    >;
    readonly readiness: (hostId?: DeviceHostId) => Effect.Effect<DeviceReadiness, DeviceError>;
    readonly readinessIfSupported: (
      hostId?: DeviceHostId,
    ) => Effect.Effect<DeviceReadiness | null, DeviceError>;
    readonly agentReadinessIfSupported: (
      hostId?: DeviceHostId,
    ) => Effect.Effect<DeviceAgentReadiness | null, DeviceError>;
    readonly currentReadiness: (hostId?: DeviceHostId) => Effect.Effect<DeviceReadiness | null>;
    readonly sessionsForThread: (threadId: ThreadId) => Effect.Effect<ReadonlyArray<DeviceSession>>;
  }
>()("@exodus/server/workspace/device/service/DeviceService") {}

interface ServiceState {
  readonly state: DeviceServiceState;
}

export interface AgentDeviceLaunchers {
  readonly bind: (input: {
    readonly session: string;
    readonly targetArgs: ReadonlyArray<string>;
  }) => Effect.Effect<string, DeviceError>;
  /** Removes every launcher whose session is not in `live`. */
  readonly prune: (live: ReadonlySet<string>) => Effect.Effect<void>;
  /** Ends the agent-device session behind a launcher, which releases its claim on the device. */
  readonly release?: (launcher: string) => Effect.Effect<void, DeviceError>;
}

export const makeWithHosts = Effect.fn("DeviceService.makeWithHosts")(function* (
  hosts: ReadonlyMap<DeviceHostId, DeviceHost.DeviceHost["Service"]>,
  testHost: DeviceService["Service"]["testHost"] = (host) =>
    Effect.fail(
      new DeviceHostUnavailableError({
        hostId: host.id,
        hostLabel: host.label,
        reason: "SSH probing is unavailable in this device service.",
      }),
    ),
  configureAgent: (
    hostId: DeviceHostId,
    endpoint: DeviceHost.AgentDaemonEndpoint & { readonly stateDir?: string | undefined },
    deviceId?: DeviceId,
  ) => Effect.Effect<string, DeviceError> = (hostId) =>
    Effect.fail(
      new DeviceHostUnavailableError({
        hostId,
        reason: "Agent configuration is unavailable in this device service.",
      }),
    ),
  installTool?: (tool: "hub" | "agent") => Effect.Effect<unknown, DeviceError>,
  launchers?: AgentDeviceLaunchers,
  /** Finalizer of an agent run, after that run is interrupted and before control treats it as finished. */
  agentCleanup?: Effect.Effect<void>,
) {
  const settings = yield* ServerSettings.ServerSettingsService;
  const digest = yield* Digest.Digest;
  const lifecycleLock = yield* Semaphore.make(1);
  const readDeviceSettings = settings.getSettings.pipe(
    Effect.map((value) => ({
      enabled: value.enableDeviceSupport,
      agentAccessEnabled: value.enableAgentDeviceAccess,
      onboardingCompleted: value.deviceOnboardingCompleted,
    })),
    Effect.mapError(
      (cause) =>
        new DeviceOperationError({ operation: "settings", reason: "settings_failed", cause }),
    ),
  );
  const initialSettings = yield* readDeviceSettings;

  const statePubSub = yield* PubSub.unbounded<DeviceServiceState>();
  const initialHosts = yield* Effect.forEach(hosts.values(), (host) => host.summary);
  let publishedHosts = new Map(hosts);
  const stateRef = yield* SynchronizedRef.make<ServiceState>({
    state: {
      supportsHostRetry: true,
      supportsToolUpdate: installTool !== undefined,
      supportsToolInspection: true,
      supportsEasHosts: false,
      supportsSimlockHosts: false,
      hosts: initialHosts,
      hostStatus: initialSettings.enabled ? "idle" : "disabled",
      hostStatuses: {},
      devices: [],
      sessions: [],
      onboardingCompleted: initialSettings.onboardingCompleted,
      agentAccessEnabled: initialSettings.agentAccessEnabled,
      hubBasePath: DEVICE_HUB_ROUTE_PREFIX,
      revision: 0,
    },
  });

  const launcherLock = yield* Semaphore.make(1);
  /** Launchers bound since startup, by agent-device session. */
  const boundLaunchers = new Map<string, string>();
  /** Launchers on a session the host leases to every thread; the host ends it, not a retiring thread. */
  const hostSessionLaunchers = new Set<string>();
  // Binding and pruning read sessions under the lock, so neither acts on a session list the other has outdated.
  // A retired session's agent-device session ends before its launcher goes, and a reopen of the same
  // device waits for the lock, so the close cannot end the reopened session.
  const pruneLaunchers = launcherLock.withPermit(
    Effect.gen(function* () {
      if (!launchers) return;
      const { state } = yield* SynchronizedRef.get(stateRef);
      const live = new Set(
        yield* Effect.forEach(state.sessions, (session) =>
          agentDeviceSession(session.threadId, session.hostId, session.deviceId),
        ).pipe(Effect.provideService(Digest.Digest, digest)),
      );
      const retired = [...boundLaunchers].filter(([session]) => !live.has(session));
      for (const [session] of retired) boundLaunchers.delete(session);
      const ending = retired.filter(([session]) => !hostSessionLaunchers.delete(session));
      const release = launchers.release;
      // A retired session's close is best-effort. Takeover uses releaseLaunchers and keeps the record.
      if (release)
        yield* Effect.forEach(ending, ([, launcher]) => release(launcher).pipe(Effect.ignore), {
          concurrency: "unbounded",
          discard: true,
        });
      yield* launchers.prune(live);
    }),
  );

  const releaseLaunchers = (
    sessions: ReadonlyArray<DeviceSession>,
    options?: {
      readonly includeHostSession?: boolean;
      /** When this returns true, this acquisition no longer owns the slot: skip the close and leave the record. */
      readonly retain?: () => boolean;
    },
  ) =>
    launcherLock.withPermit(
      Effect.forEach(
        sessions,
        (session) =>
          Effect.gen(function* () {
            const name = yield* agentDeviceSession(
              session.threadId,
              session.hostId,
              session.deviceId,
            ).pipe(Effect.provideService(Digest.Digest, digest));
            const launcher = boundLaunchers.get(name);
            if (!launcher || !launchers?.release) return;
            if (!options?.includeHostSession && hostSessionLaunchers.has(name)) return;
            if (options?.retain?.()) return;
            yield* launchers.release(launcher);
            hostSessionLaunchers.delete(name);
            boundLaunchers.delete(name);
          }),
        { discard: true },
      ),
    );

  // Uninterruptible so a committed retirement always prunes, even if its caller is cancelled.
  const publish = (update: (state: DeviceServiceState) => DeviceServiceState) =>
    SynchronizedRef.modifyEffect(stateRef, ({ state }) => {
      const next = { ...update(state), revision: state.revision + 1 };
      const retired = state.sessions.some((session) => !next.sessions.includes(session));
      return PubSub.publish(statePubSub, next).pipe(
        Effect.as([{ next, retired }, { state: next }] as const),
      );
    }).pipe(
      Effect.tap(({ retired }) => (retired ? pruneLaunchers : Effect.void)),
      Effect.map(({ next }) => next),
      Effect.uninterruptible,
    );

  const resolveHost = Effect.fn("DeviceService.resolveHost")(function* (
    hostId: DeviceHostId | undefined,
  ) {
    const id = hostId ?? LOCAL_DEVICE_HOST_ID;
    const host = hosts.get(id);
    if (!host) {
      return yield* new DeviceHostUnavailableError({ hostId: id, reason: "Unknown host." });
    }
    return host;
  });

  const hostConfigurationChanged = (host: DeviceHost.DeviceHost["Service"]) =>
    new DeviceHostUnavailableError({
      hostId: host.id,
      hostLabel: host.label,
      reason: "Host configuration changed. Retry the operation.",
    });

  // Readiness phases replace the shown detail; this restores an incomplete listing's cause once ready.
  const discoveryDetails = new Map<DeviceHostId, string>();

  const setHostStatus = (
    hostId: DeviceHostId,
    status: DeviceServiceState["hostStatuses"][string],
  ) =>
    Effect.suspend(() =>
      !hosts.has(hostId)
        ? SynchronizedRef.get(stateRef).pipe(Effect.map(({ state }) => state))
        : publish((state) => {
            const previous = state.hostStatuses[hostId];
            const detail =
              status.detail ??
              (status.status === "ready" &&
              (previous?.incompletePlatforms || previous?.androidDiscoveryIncomplete)
                ? discoveryDetails.get(hostId)
                : undefined);
            return {
              ...state,
              ...(hostId === LOCAL_DEVICE_HOST_ID
                ? { hostStatus: status.status, hostStatusDetail: detail }
                : {}),
              hostStatuses: {
                ...state.hostStatuses,
                [hostId]: {
                  ...(previous?.androidDiscoveryIncomplete
                    ? { androidDiscoveryIncomplete: true }
                    : {}),
                  ...(previous?.incompletePlatforms
                    ? { incompletePlatforms: previous.incompletePlatforms }
                    : {}),
                  ...status,
                  ...(detail ? { detail } : {}),
                },
              },
            };
          }),
    );

  const catalog = makeDeviceHostCatalog({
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
  });
  const {
    readiness,
    readinessIfSupported,
    agentReadinessIfSupported,
    currentReadiness,
    refresh,
    list,
    inspect,
    retryHost,
    configure,
  } = catalog;
  const control = yield* makeDeviceSessionControl;
  const {
    open,
    close,
    shutdown,
    screenshot,
    detail,
    action,
    develop,
    sessionsForThread,
    locateDevice,
    locateSession,
  } = makeDeviceSessionOperations({
    hosts,
    resolveHost,
    hostConfigurationChanged,
    readiness,
    currentReadiness,
    refresh,
    publish,
    stateRef,
    lifecycleLock,
    readDeviceSettings,
    digest,
    releaseLaunchers,
    runAgent: control.runAgent,
  });
  const resolvedControlDevice = Effect.fn("DeviceService.resolvedControlDevice")(function* (input: {
    readonly hostId?: DeviceHostId | undefined;
    readonly deviceId: DeviceId;
  }) {
    const located = yield* locateDevice(input);
    if (Option.isNone(located)) {
      return yield* new DeviceNotFoundError({
        hostId: input.hostId ?? LOCAL_DEVICE_HOST_ID,
        deviceId: input.deviceId,
      });
    }
    return { hostId: located.value.hostId, deviceId: located.value.id };
  });
  // The list and the control slot are separate. A device that has gone offline is absent from
  // the list, and release must still clear the slot that is blocking the next viewer.
  const releasedControlDevice = Effect.fn("DeviceService.releasedControlDevice")(function* (input: {
    readonly hostId?: DeviceHostId | undefined;
    readonly deviceId: DeviceId;
  }) {
    if (input.hostId !== undefined) return { hostId: input.hostId, deviceId: input.deviceId };
    const held = control
      .snapshot()
      .devices.flatMap((entry) =>
        entry.deviceId === input.deviceId &&
        entry.controllerId !== null &&
        entry.hostId !== undefined
          ? [entry.hostId]
          : [],
      );
    if (held.length > 1) {
      return yield* new DeviceHostAmbiguousError({
        deviceId: input.deviceId,
        hosts: held.map((id) => ({ id })),
      });
    }
    return { hostId: held[0] ?? LOCAL_DEVICE_HOST_ID, deviceId: input.deviceId };
  });

  // Sessions live in memory, so this removes every launcher a previous run left behind.
  yield* pruneLaunchers;

  return {
    ...DeviceService.of({
      testHost,
      updateTool: Effect.fn("DeviceService.updateTool")(function (tool) {
        return lifecycleLock.withPermit(
          Effect.gen(function* () {
            if (!installTool)
              return yield* new DeviceOperationError({
                operation: "update device tool",
                reason: "request_failed",
                cause: new Error("Tool installation is unavailable in this device service."),
              });
            yield* installTool(tool);
            return yield* inspect;
          }),
        );
      }),
      retryHost,
      inspect,
      easAccount: Effect.fn("DeviceService.easAccount")(function () {
        return Effect.fail(
          new DeviceEasAccountError({
            reason: "Expo accounts are unavailable in this device service.",
          }),
        );
      }),
      simlockIdentity: Effect.fn("DeviceService.simlockIdentity")(function () {
        return Effect.fail(
          new DeviceSimlockIdentityError({
            reason: "Simlock hosts are unavailable in this device service.",
          }),
        );
      }),
      agentTarget: Effect.fn("DeviceService.agentTarget")((input) => {
        const target = Effect.gen(function* () {
          const host = yield* resolveHost(input.hostId);
          const ready = yield* agentReadinessIfSupported(input.hostId);
          if (!ready)
            return yield* new DeviceHostUnavailableError({
              hostId: host.id,
              hostLabel: host.label,
              reason:
                "Agent device access requires enabled device support, agent access, and an available simulator platform on this host.",
            });
          const { configPath, agentDeviceId, boundSession, installDirectory } =
            yield* lifecycleLock.withPermit(
              Effect.gen(function* () {
                if (hosts.get(host.id) !== host) return yield* hostConfigurationChanged(host);
                if (ready.devices.agentEndpoint) {
                  const endpoint = yield* ready.devices.agentEndpoint(input.deviceId);
                  return {
                    configPath: yield* configureAgent(input.hostId, endpoint, input.deviceId),
                    agentDeviceId: endpoint.agentDeviceId,
                    boundSession: endpoint.session,
                    installDirectory: endpoint.installDirectory,
                  };
                }
                if (!ready.agentDevice)
                  return yield* new DeviceHostUnavailableError({
                    hostId: host.id,
                    hostLabel: host.label,
                    reason: "This host has no agent-device daemon.",
                  });
                return {
                  configPath: yield* configureAgent(input.hostId, ready.agentDevice),
                  agentDeviceId: input.deviceId,
                  boundSession: undefined,
                  installDirectory: undefined,
                };
              }),
            );
          const ownSession = yield* agentDeviceSession(
            input.threadId,
            input.hostId,
            input.deviceId,
          ).pipe(Effect.provideService(Digest.Digest, digest));
          if (boundSession) hostSessionLaunchers.add(ownSession);
          const session = boundSession ?? ownSession;
          return {
            agentDeviceId,
            session,
            args: ["--config", configPath, "--session", session],
            installDirectory,
          };
        });
        return control.runAgent(
          input.hostId,
          input.deviceId,
          agentCleanup === undefined ? target : target.pipe(Effect.ensuring(agentCleanup)),
        );
      }),
      agentLauncher: Effect.fn("DeviceService.agentLauncher")(function* ({
        targetArgs,
        ...target
      }) {
        const admitted = control.agentEpoch(target);
        if (admitted === undefined) return Option.none();
        yield* control.runAgent(target.hostId, target.deviceId, Effect.void);
        if (!launchers)
          return yield* new DeviceHostUnavailableError({
            hostId: target.hostId,
            reason: "Agent launchers are unavailable in this device service.",
          });
        const session = yield* agentDeviceSession(
          target.threadId,
          target.hostId,
          target.deviceId,
        ).pipe(Effect.provideService(Digest.Digest, digest));
        return yield* launcherLock.withPermit(
          Effect.gen(function* () {
            if (!control.agentMayBind(target, admitted)) return Option.none();
            const { state } = yield* SynchronizedRef.get(stateRef);
            if (
              !state.sessions.some(
                (live) =>
                  live.threadId === target.threadId &&
                  live.hostId === target.hostId &&
                  live.deviceId === target.deviceId,
              )
            )
              return Option.none();
            const launcher = yield* launchers.bind({ session, targetArgs });
            boundLaunchers.set(session, launcher);
            return Option.some(launcher);
          }),
        );
      }),
      state: SynchronizedRef.get(stateRef).pipe(Effect.map(({ state }) => state)),
      subscribe: PubSub.subscribe(statePubSub),
      configure,
      list,
      open,
      close,
      shutdown,
      detail,
      action,
      develop,
      takeControl: Effect.fn("DeviceService.takeControl")(function* (input: {
        readonly viewerId: string;
        readonly deviceId: DeviceId;
        readonly hostId?: DeviceHostId | undefined;
      }) {
        const device = yield* resolvedControlDevice(input);
        const token = control.armLauncherHandoff(device);
        const taken = yield* control
          .take({ viewerId: input.viewerId, hostId: device.hostId, deviceId: device.deviceId })
          .pipe(
            Effect.tapError(() =>
              Effect.sync(() => {
                control.disarmLauncherHandoff(device, token);
              }),
            ),
          );
        const epoch = taken.epoch;
        const { state } = yield* SynchronizedRef.get(stateRef);
        const released = yield* releaseLaunchers(
          state.sessions.filter(
            (session) => session.deviceId === device.deviceId && session.hostId === device.hostId,
          ),
          {
            includeHostSession: true,
            retain: () =>
              control
                .snapshot()
                .devices.find(
                  (entry) => entry.deviceId === device.deviceId && entry.hostId === device.hostId,
                )?.epoch !== epoch,
          },
        ).pipe(Effect.exit);
        const stillCurrent = control.settleLauncherHandoff(device, epoch, Exit.isFailure(released));
        if (!stillCurrent) {
          return yield* new DeviceControlInterrupted({
            deviceId: device.deviceId,
            reason: "released",
          });
        }
        yield* control.republish();
        return control.snapshot();
      }),
      releaseControl: Effect.fn("DeviceService.releaseControl")(function* (input: {
        readonly viewerId: string;
        readonly deviceId: DeviceId;
        readonly hostId?: DeviceHostId | undefined;
      }) {
        const device = yield* releasedControlDevice(input);
        return yield* control.release({
          viewerId: input.viewerId,
          hostId: device.hostId,
          deviceId: device.deviceId,
        });
      }),
      controlSnapshot: () => control.snapshot(),
      controlChanges: () => Stream.concat(Stream.make(control.snapshot()), control.changes),
      screenshot,
      locateDevice,
      locateSession,
      readiness,
      readinessIfSupported,
      agentReadinessIfSupported,
      currentReadiness,
      sessionsForThread,
    }),
    setHostStatus,
    withLifecycleLock: lifecycleLock.withPermit,
    refreshHosts: Effect.gen(function* () {
      const summaries = yield* Effect.forEach(hosts.values(), (host) => host.summary);
      const unchanged = (id: DeviceHostId) =>
        hosts.has(id) && hosts.get(id) === publishedHosts.get(id);
      yield* publish((state) => ({
        ...state,
        hosts: summaries,
        hostStatuses: Object.fromEntries(
          Object.entries(state.hostStatuses).filter(([id]) => unchanged(id)),
        ),
        devices: state.devices.filter((device) => unchanged(device.hostId)),
        sessions: state.sessions.filter((session) => unchanged(session.hostId)),
      }));
      publishedHosts = new Map(hosts);
    }),
  };
});
export const stateStream = (service: DeviceService["Service"]): Stream.Stream<DeviceServiceState> =>
  Stream.unwrap(
    Effect.gen(function* () {
      // Subscribe before reading so no change is lost.
      const subscription = yield* service.subscribe;
      const initial = yield* service.state;
      return Stream.concat(Stream.make(initial), Stream.fromSubscription(subscription));
    }),
  ).pipe(Stream.scoped);

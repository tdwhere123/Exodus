import {
  developOnHost,
  type DevelopmentRequest,
  type DevelopmentReport,
} from "./DeviceDevelopment.ts";
import {
  DeviceHostId,
  DeviceId,
  DeviceHostAmbiguousError,
  DeviceHostUnavailableError,
  DeviceControlInterrupted,
  DeviceNotFoundError,
  DeviceOnOtherHostError,
  DeviceOperationError,
  DevicePlatformUnavailableError,
  type DeviceActionInput,
  type DeviceCloseInput,
  type DeviceDetailInput,
  type DeviceError,
  type DeviceOpenInput,
  type DevicePlatform,
  type DeviceServiceState,
  type DeviceSession,
  type DeviceShutdownInput,
  type DeviceSummary,
} from "@exodus/contracts/workspace";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import { extractPng } from "@exodus/shared/png";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SynchronizedRef from "effect/SynchronizedRef";
import { readDeviceDetail, runDeviceAction } from "../control/DeviceActions.ts";
import * as DeviceHost from "../hosts/DeviceHost.ts";
import { agentDeviceSession } from "../control/AgentDeviceTarget.ts";
import * as Digest from "effect/crypto/Digest";
import type { DeviceReadiness } from "./DeviceHostCatalog.ts";

export interface DeviceScreenshot {
  readonly device: DeviceSummary;
  readonly png: Uint8Array;
}

export { DeviceHostAmbiguousError, DeviceOnOtherHostError };

export const makeDeviceSessionOperations = (input: {
  readonly hosts: ReadonlyMap<DeviceHostId, DeviceHost.DeviceHost["Service"]>;
  readonly resolveHost: (
    hostId: DeviceHostId | undefined,
  ) => Effect.Effect<DeviceHost.DeviceHost["Service"], DeviceError>;
  readonly hostConfigurationChanged: (
    host: DeviceHost.DeviceHost["Service"],
  ) => DeviceHostUnavailableError;
  readonly readiness: (hostId?: DeviceHostId) => Effect.Effect<DeviceReadiness, DeviceError>;
  readonly currentReadiness: (hostId?: DeviceHostId) => Effect.Effect<DeviceReadiness | null>;
  readonly refresh: (ready: DeviceReadiness) => Effect.Effect<DeviceServiceState, DeviceError>;
  readonly publish: (
    update: (state: DeviceServiceState) => DeviceServiceState,
  ) => Effect.Effect<DeviceServiceState>;
  readonly stateRef: SynchronizedRef.SynchronizedRef<{ readonly state: DeviceServiceState }>;
  readonly lifecycleLock: {
    withPermit: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  };
  readonly readDeviceSettings: Effect.Effect<{ readonly enabled: boolean }, DeviceError>;
  readonly digest: Digest.Digest["Service"];
  readonly releaseLaunchers: (
    sessions: ReadonlyArray<DeviceSession>,
  ) => Effect.Effect<void, DeviceError>;
  readonly runAgent: <A, E, R>(
    hostId: DeviceHostId,
    deviceId: DeviceId,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | DeviceControlInterrupted, R>;
}) => {
  const {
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
    runAgent,
  } = input;

  const findDevice = (
    state: DeviceServiceState,
    hostId: DeviceHostId,
    deviceId: DeviceId,
  ): DeviceSummary | undefined =>
    state.devices.find((device) => device.hostId === hostId && device.id === deviceId);

  const ensurePlatform = Effect.fn("DeviceService.ensurePlatform")(function* (
    host: DeviceHost.DeviceHost["Service"],
    platform: DevicePlatform,
  ) {
    const availability = yield* host.platformAvailability(platform);
    if (!availability.available) {
      return yield* new DevicePlatformUnavailableError({
        hostId: host.id,
        platform,
        reason: availability.reason ?? "Platform toolchain missing.",
      });
    }
  });

  const open = Effect.fn("DeviceService.open")(function* (
    input: DeviceOpenInput,
    context?: DeviceHost.DeviceOpenContext,
  ) {
    const host = yield* resolveHost(input.hostId);
    yield* ensurePlatform(host, input.platform);
    const ready = yield* readiness(host.id);
    let state = yield* refresh(ready);
    let device = findDevice(state, host.id, input.deviceId);
    if (!device) {
      return yield* new DeviceNotFoundError({ hostId: host.id, deviceId: input.deviceId });
    }
    // Hosts that route their own streams never encode emulator video with serve-emu's ffmpeg.
    if (device.platform === "android" && !device.physical && !ready.upstream) {
      // Resolve the override on the device host the way its hub does.
      const encoders = yield* ready.run(ready.nodePath, [
        "-e",
        `const { spawnSync } = require("node:child_process");
  const result = spawnSync(process.env.SERVE_EMU_FFMPEG?.trim() || "ffmpeg", ["-hide_banner", "-encoders"], {
    stdio: "inherit", timeout: 10000, killSignal: "SIGKILL",
  });
  process.exitCode = result.error ? 1 : (result.status ?? 1);`,
      ]);
      if (encoders.code !== 0) {
        return yield* new DevicePlatformUnavailableError({
          hostId: host.id,
          platform: "android",
          reason:
            "Android emulator video needs working ffmpeg with the libx264 encoder. Install it on the device host's PATH or set SERVE_EMU_FFMPEG there, then retry opening the emulator. After changing PATH or SERVE_EMU_FFMPEG, turn device support off and on for SSH hosts, or restart the local environment server.",
        });
      }
      if (!/^\s*V\S*[ \t]+libx264(?:[ \t]|$)/m.test(`${encoders.stdout}\n${encoders.stderr}`)) {
        return yield* new DevicePlatformUnavailableError({
          hostId: host.id,
          platform: "android",
          reason:
            "Android emulator video needs the libx264 encoder. Install an ffmpeg build that includes libx264 on the device host, then retry opening the emulator. After changing PATH or SERVE_EMU_FFMPEG, turn device support off and on for SSH hosts, or restart the local environment server.",
        });
      }
    }
    if (!device.booted && input.boot !== false) {
      const booting = { ...device, threadId: input.threadId };
      yield* publish((current) => ({
        ...current,
        bootingDevices: [
          ...(current.bootingDevices ?? []).filter(
            (entry) => entry.hostId !== booting.hostId || entry.id !== booting.id,
          ),
          booting,
        ],
      }));
      const bootedId = yield* ready.devices.boot(device, context).pipe(
        Effect.ensuring(
          publish((current) => ({
            ...current,
            bootingDevices: (current.bootingDevices ?? []).filter(
              (entry) => entry.hostId !== booting.hostId || entry.id !== booting.id,
            ),
          })),
        ),
      );
      state = yield* refresh(ready);
      // Retained entries predate the boot, so only a complete listing confirms the booted device.
      device = state.hostStatuses[host.id]?.incompletePlatforms?.includes(device.platform)
        ? undefined
        : (findDevice(state, host.id, bootedId) ?? findDevice(state, host.id, device.id));
      if (!device) {
        return yield* new DeviceNotFoundError({ hostId: host.id, deviceId: bootedId });
      }
    } else if (device.booted) {
      yield* ready.devices.attach(device);
    }
    if (hosts.get(host.id) !== host) return yield* hostConfigurationChanged(host);
    const openedAt = DateTime.formatIso(yield* DateTime.now);
    const session: DeviceSession = {
      threadId: input.threadId,
      hostId: host.id,
      deviceId: device.id,
      platform: device.platform,
      openedAt,
    };
    yield* lifecycleLock.withPermit(
      Effect.gen(function* () {
        if (!(yield* readDeviceSettings).enabled)
          return yield* new DeviceHostUnavailableError({
            hostId: host.id,
            hostLabel: host.label,
            reason: "Device support was turned off while the device was opening.",
          });
        yield* publish((current) => ({
          ...current,
          sessions: [
            ...current.sessions.filter(
              (existing) =>
                !(
                  existing.threadId === session.threadId &&
                  existing.hostId === session.hostId &&
                  existing.deviceId === session.deviceId
                ),
            ),
            session,
          ],
        }));
      }),
    );
    return session;
  });

  const refreshAfterShutdown = (ready: DeviceReadiness) =>
    refresh(ready).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Device discovery unavailable after shutdown", { cause }),
      ),
    );

  const shutdownDevice = Effect.fn("DeviceService.shutdownDevice")(function* (
    ready: DeviceReadiness,
    deviceId: DeviceId,
    platform: DevicePlatform,
  ) {
    yield* ready.devices.shutdown({ id: deviceId, platform });
    yield* publish((state) => ({
      ...state,
      devices: state.devices.map((device) =>
        device.hostId === ready.hostId && device.id === deviceId
          ? { ...device, booted: false }
          : device,
      ),
    }));
  });

  const releaseAgentSessions = Effect.fn("DeviceService.releaseAgentSessions")(function* (
    sessions: ReadonlyArray<DeviceSession>,
  ) {
    for (const session of sessions) {
      const host = yield* resolveHost(session.hostId);
      const ready = yield* host.current;
      // A lost SSH tunnel does not establish that the remote daemon stopped.
      if (!ready && (yield* host.summary).kind === "ssh")
        return yield* new DeviceHostUnavailableError({
          hostId: session.hostId,
          hostLabel: host.label,
          reason: "Device host is reconnecting. Retry close after it reconnects.",
        });
      if (ready?.releaseAgentSession) {
        const name = yield* agentDeviceSession(
          session.threadId,
          session.hostId,
          session.deviceId,
        ).pipe(Effect.provideService(Digest.Digest, digest));
        yield* ready.releaseAgentSession(name, session.deviceId);
      }
    }
  });

  const close = Effect.fn("DeviceService.close")(function* (input: DeviceCloseInput) {
    // Open publishes under the same lock; an old close must not release a reopened claim.
    const closing = yield* lifecycleLock.withPermit(
      Effect.gen(function* () {
        const { state } = yield* SynchronizedRef.get(stateRef);
        const closing = state.sessions.filter(
          (session) =>
            session.threadId === input.threadId &&
            (input.hostId === undefined || session.hostId === input.hostId) &&
            (input.deviceId === undefined || session.deviceId === input.deviceId),
        );
        const ending = input.shutdown
          ? state.sessions.filter((session) =>
              closing.some(
                (closed) =>
                  closed.hostId === session.hostId && closed.deviceId === session.deviceId,
              ),
            )
          : closing;
        yield* releaseAgentSessions(ending);
        if (input.shutdown) yield* releaseLaunchers(ending);
        if (input.shutdown) {
          for (const session of closing) {
            const ready = yield* currentReadiness(session.hostId);
            if (!ready)
              return yield* new DeviceHostUnavailableError({
                hostId: session.hostId,
                reason: "Device host is not running. Reconnect before retrying close.",
              });
            yield* shutdownDevice(ready, session.deviceId, session.platform);
          }
        }
        yield* publish((current) => ({
          ...current,
          sessions: current.sessions.filter((session) => !ending.includes(session)),
        }));
        return closing;
      }),
    );
    if (input.shutdown)
      yield* Effect.forEach(
        closing,
        (session) =>
          currentReadiness(session.hostId).pipe(
            Effect.flatMap((ready) => (ready ? refreshAfterShutdown(ready) : Effect.void)),
          ),
        { discard: true },
      );
  });

  const shutdown = Effect.fn("DeviceService.shutdown")(function* (input: DeviceShutdownInput) {
    const host = yield* resolveHost(input.hostId);
    yield* readiness(host.id);
    const ready = yield* lifecycleLock.withPermit(
      Effect.gen(function* () {
        if (hosts.get(host.id) !== host) return yield* hostConfigurationChanged(host);
        const ready = yield* currentReadiness(host.id);
        if (!ready)
          return yield* new DeviceHostUnavailableError({
            hostId: host.id,
            reason: "Device host is not running. Reconnect before retrying shutdown.",
          });
        const { state } = yield* SynchronizedRef.get(stateRef);
        const ending = state.sessions.filter(
          (session) => session.hostId === host.id && session.deviceId === input.deviceId,
        );
        // Clean up while the device is reachable, but do not retire the local claims
        // until shutdown is confirmed. A failed release or power-off remains retryable.
        yield* releaseAgentSessions(ending);
        yield* releaseLaunchers(ending);
        yield* shutdownDevice(ready, input.deviceId, input.platform);
        yield* publish((current) => ({
          ...current,
          sessions: current.sessions.filter((session) => !ending.includes(session)),
        }));
        return ready;
      }),
    );
    yield* refreshAfterShutdown(ready);
  });

  const screenshot = Effect.fn("DeviceService.screenshot")(function* (input: {
    readonly hostId?: DeviceHostId | undefined;
    readonly deviceId: DeviceId;
  }) {
    const { ready, device } = yield* resolveDevice(input.hostId, input.deviceId);
    const bytes = yield* ready.devices.screenshot(device);
    const png = extractPng(bytes);
    if (png === undefined) {
      return yield* new DeviceOperationError({
        operation: "screenshot",
        reason: "hub_rejected",
        cause: `The hub returned ${bytes.length} bytes without a complete PNG.`,
      });
    }
    return { device, png };
  });

  const resolveDevice = Effect.fn("DeviceService.resolveDevice")(function* (
    hostId: DeviceHostId | undefined,
    deviceId: DeviceId,
  ) {
    const host = yield* resolveHost(hostId);
    const ready = yield* readiness(host.id);
    const { state } = yield* SynchronizedRef.get(stateRef);
    const device =
      findDevice(state, host.id, deviceId) ?? findDevice(yield* refresh(ready), host.id, deviceId);
    if (!device) return yield* new DeviceNotFoundError({ hostId: host.id, deviceId });
    return { ready, device };
  });

  const detail = Effect.fn("DeviceService.detail")(function* (input: DeviceDetailInput) {
    const { ready, device } = yield* resolveDevice(input.hostId, input.deviceId);
    const read = yield* readDeviceDetail(ready, device.platform, device.id);
    return {
      hostId: ready.hostId,
      deviceId: device.id,
      settings: read.settings,
      foregroundApp: read.foregroundApp,
      readAt: DateTime.formatIso(yield* DateTime.now),
    };
  });

  const locate = <T extends { readonly hostId: DeviceHostId }>(
    state: DeviceServiceState,
    input: { readonly hostId?: DeviceHostId | undefined; readonly deviceId: DeviceId },
    matches: ReadonlyArray<T>,
  ): Effect.Effect<Option.Option<T>, DeviceHostAmbiguousError | DeviceOnOtherHostError> => {
    const named = (id: DeviceHostId) => ({
      id,
      label: state.hosts.find((host) => host.id === id)?.label,
    });
    const onHost = matches.filter(
      (match) => input.hostId === undefined || match.hostId === input.hostId,
    );
    const hostIds = [...new Set(onHost.map((match) => match.hostId))];
    if (hostIds.length === 1) return Effect.succeedSome(onHost.at(-1)!);
    if (hostIds.length > 1) {
      return Effect.fail(
        new DeviceHostAmbiguousError({ deviceId: input.deviceId, hosts: hostIds.map(named) }),
      );
    }
    const elsewhere = [...new Set(matches.map((match) => match.hostId))];
    return input.hostId !== undefined && elsewhere.length > 0
      ? Effect.fail(
          new DeviceOnOtherHostError({
            deviceId: input.deviceId,
            host: named(input.hostId),
            hosts: elsewhere.map(named),
          }),
        )
      : Effect.succeedNone;
  };

  const action = Effect.fn("DeviceService.action")(function* (input: DeviceActionInput) {
    const { state } = yield* SynchronizedRef.get(stateRef);
    const located = yield* locate(
      state,
      input,
      state.devices.filter((device) => device.id === input.deviceId),
    );
    const hostId = Option.isSome(located) ? located.value.hostId : input.hostId;
    const deviceId = Option.isSome(located) ? located.value.id : input.deviceId;
    const { ready, device } = yield* resolveDevice(hostId, deviceId);
    yield* runAgent(device.hostId, device.id, runDeviceAction(ready, device.platform, input));
    return yield* detail({ hostId: ready.hostId, deviceId: device.id });
  });

  const develop = Effect.fn("DeviceService.develop")(function* (
    request: DevelopmentRequest,
    readProjects: Effect.Effect<DevelopmentReport["projects"], DeviceError>,
  ) {
    const { hostId } = request;
    const host = hosts.get(hostId);
    const denied = new DeviceHostUnavailableError({
      hostId,
      reason: "Enable device support and connect a local or SSH development host first.",
    });
    if (!host || !(yield* readDeviceSettings).enabled) return yield* denied;
    const summary = yield* host.summary;
    if (summary.kind !== "local" && summary.kind !== "ssh") return yield* denied;
    const current = yield* currentReadiness(hostId);
    const runtime =
      current ??
      (host.developmentTools
        ? yield* host.developmentTools.pipe(Effect.mapError(() => denied))
        : null);
    if (!runtime) return yield* denied;
    const tools = { hostId, nodePath: runtime.nodePath, run: runtime.run };
    const { state } = yield* SynchronizedRef.get(stateRef);
    if (hosts.get(hostId) !== host) return yield* denied;
    if (request.type === "probe") {
      const projects = summary.kind === "local" ? yield* readProjects : [];
      return { ...state, development: yield* developOnHost(tools, request, projects) };
    }
    const result = yield* lifecycleLock.withPermit(
      Effect.gen(function* () {
        if (hosts.get(hostId) !== host || !(yield* readDeviceSettings).enabled)
          return yield* denied;
        const latest = (yield* SynchronizedRef.get(stateRef)).state;
        if (request.type === "create") {
          yield* developOnHost(tools, request, []);
          return latest;
        }
        const status = latest.hostStatuses[hostId];
        if (
          !current ||
          summary.kind !== "local" ||
          status?.status !== "ready" ||
          status.androidDiscoveryIncomplete ||
          status.incompletePlatforms?.includes("android") ||
          !latest.sessions.some(
            (s) =>
              s.hostId === hostId &&
              s.threadId === request.threadId &&
              s.openedAt === request.openedAt &&
              s.deviceId === request.deviceId &&
              s.platform === "android",
          ) ||
          !latest.devices.some(
            (d) =>
              d.hostId === hostId &&
              d.id === request.deviceId &&
              d.booted &&
              d.platform === "android",
          )
        )
          return yield* new DeviceHostUnavailableError({
            hostId,
            reason: "Open a live Android session first.",
          });
        const projects = yield* readProjects;
        yield* runAgent(hostId, request.deviceId, developOnHost(tools, request, projects));
        return latest;
      }),
    );
    return request.type === "create" && current ? yield* refresh(current) : result;
  });
  const sessionsForThread = (threadId: ThreadId) =>
    SynchronizedRef.get(stateRef).pipe(
      Effect.map(({ state }) => state.sessions.filter((session) => session.threadId === threadId)),
    );

  const locateDevice = Effect.fn("DeviceService.locateDevice")(function* (input: {
    readonly hostId?: DeviceHostId | undefined;
    readonly deviceId: DeviceId;
  }) {
    const { state } = yield* SynchronizedRef.get(stateRef);
    return yield* locate(
      state,
      input,
      state.devices.filter((device) => device.id === input.deviceId),
    );
  });

  const locateSession = Effect.fn("DeviceService.locateSession")(function* (input: {
    readonly threadId: ThreadId;
    readonly hostId?: DeviceHostId | undefined;
    readonly deviceId: DeviceId;
  }) {
    const { state } = yield* SynchronizedRef.get(stateRef);
    return yield* locate(
      state,
      input,
      state.sessions.filter(
        (session) => session.threadId === input.threadId && session.deviceId === input.deviceId,
      ),
    );
  });

  return {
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
  };
};

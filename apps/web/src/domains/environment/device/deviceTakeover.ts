import type { DeviceControlEntry, DeviceId } from "@exodus/contracts/workspace";

import type { AiTakeoverPhase } from "~/domains/files/writer-status/FileWriterBanner";

/** A command result can arrive before the subscription. The higher epoch is the server's latest. */
export function preferredControlEntry(
  live: DeviceControlEntry | null,
  commanded: DeviceControlEntry | null,
): DeviceControlEntry | null {
  if (commanded == null) return live;
  if (live == null) return commanded;
  return live.epoch >= commanded.epoch ? live : commanded;
}

export function findDeviceControlEntry(
  devices: readonly DeviceControlEntry[] | null | undefined,
  deviceId: DeviceId,
  hostId?: string | null,
): DeviceControlEntry | null {
  if (!devices) return null;
  return (
    devices.find((entry) => {
      if (entry.deviceId !== deviceId) return false;
      if (hostId == null || entry.hostId == null) return true;
      return entry.hostId === hostId;
    }) ?? null
  );
}

/** The session the server marked as this connection. Several or none is not an identity. */
export function currentConnectionSessionId(
  sessions: readonly { readonly sessionId: string; readonly current: boolean }[] | null | undefined,
): string | null {
  const current = sessions?.filter((session) => session.current) ?? [];
  return current.length === 1 ? current[0]!.sessionId : null;
}

export interface DeviceControlPhaseInput {
  readonly snapshotKnown: boolean;
  /** Authenticated session id for this connection. Null until the server names it. */
  readonly selfSessionId: string | null;
  readonly entry: DeviceControlEntry | null;
  /** Snapshot-level handoff: control was recorded, in-flight agent work is not finished. */
  readonly snapshotHandoff?: "pending" | undefined;
  /**
   * This window has a take or release in flight.
   * That is separate from a seated user whose launcher cleanup is still pending.
   */
  readonly requestPending: boolean;
}

/**
 * `you` is this connection's confirmed ownership after handoff has cleared.
 * `cleanup` is this connection already seated while launcher close is still pending.
 * An unanswered request, or a controller whose session is not this connection's, stays `waiting`.
 * Another connection's controller id is `another` and cannot hand the device back.
 */
export function deviceControlPhase(input: DeviceControlPhaseInput): AiTakeoverPhase {
  if (!input.snapshotKnown) return input.requestPending ? "waiting" : "unknown";

  const controllerId = input.entry?.controllerId ?? null;
  const ownedBySelf = input.selfSessionId != null && controllerId === input.selfSessionId;
  const ownedByOther =
    input.selfSessionId != null && controllerId != null && controllerId !== input.selfSessionId;
  if (ownedByOther) return "another";

  const pending = input.entry?.handoff === "pending" || input.snapshotHandoff === "pending";
  if (ownedBySelf && pending) return "cleanup";
  if (ownedBySelf) return "you";
  if (controllerId != null) return "waiting";
  if (pending || input.requestPending) return "waiting";
  return "agent";
}

/**
 * Hand-back exists only after this connection's control is confirmed.
 * A seated pending handoff can retry cleanup or cancel. An in-flight request offers neither.
 */
export function deviceControlOffers(
  phase: AiTakeoverPhase,
  requestPending = false,
): {
  readonly take: boolean;
  readonly release: boolean;
  readonly retryCleanup: boolean;
  readonly cancelHandoff: boolean;
} {
  if (requestPending) {
    return { take: false, release: false, retryCleanup: false, cancelHandoff: false };
  }
  return {
    take: phase === "agent",
    release: phase === "you",
    retryCleanup: phase === "cleanup",
    cancelHandoff: phase === "cleanup",
  };
}

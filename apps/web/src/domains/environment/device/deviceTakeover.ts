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
  /** This window asked to take control and has not yet seen the server name a holder. */
  readonly requestPending: boolean;
}

/**
 * `you` is only this connection's confirmed ownership.
 * A pending handoff and an unanswered take stay `waiting`.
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
  if (ownedBySelf && pending) return "waiting";
  if (ownedBySelf) return "you";
  if (controllerId != null) return "waiting";
  if (pending || input.requestPending) return "waiting";
  return "agent";
}

/** Hand-back exists only after this connection's control is confirmed. */
export function deviceControlOffers(phase: AiTakeoverPhase): {
  readonly take: boolean;
  readonly release: boolean;
} {
  return { take: phase === "agent", release: phase === "you" };
}

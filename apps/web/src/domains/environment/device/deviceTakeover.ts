import type { DeviceControlEntry, DeviceId } from "@exodus/contracts/workspace";

import type { AiTakeoverPhase } from "~/domains/files/writer-status/FileWriterBanner";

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

/** A null controller means the slot is empty and an agent may operate the device. */
export function deviceControlPhase(
  known: boolean,
  entry: DeviceControlEntry | null,
): AiTakeoverPhase {
  if (!known) return "unknown";
  if (entry?.handoff === "pending") return "another";
  if (entry == null || entry.controllerId === null) return "agent";
  return "another";
}

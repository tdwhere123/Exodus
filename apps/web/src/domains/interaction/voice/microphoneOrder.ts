import type { VoiceMicrophoneEntry } from "@exodus/contracts/host";

import type { BrowserMicrophone } from "./capture/browserMicrophones";

export type MicrophoneEntry = VoiceMicrophoneEntry;

const SYSTEM_DEFAULT: MicrophoneEntry = { kind: "default" };

// Chromium lists the current default and Windows communications device under these ids too.
const ALIAS_DEVICE_IDS = new Set(["", "default", "communications"]);

/** True for ids that stand for the system default, including the id-less input shown before permission. */
export function isSystemDefaultDeviceId(deviceId: string): boolean {
  return ALIAS_DEVICE_IDS.has(deviceId);
}

function microphoneEntryKey(entry: MicrophoneEntry): string {
  return entry.kind === "default" ? "default" : `device:${entry.deviceId}`;
}

/**
 * The first entry that is connected right now. System default always is. Before microphone
 * permission the browser hides device ids, so the first entry is used as it was saved.
 */
function preferredMicrophone(
  order: ReadonlyArray<MicrophoneEntry>,
  devices: ReadonlyArray<BrowserMicrophone>,
): MicrophoneEntry {
  if (devices.every((device) => !device.deviceId)) return order[0] ?? SYSTEM_DEFAULT;
  return (
    order.find(
      (entry) =>
        entry.kind === "default" || devices.some((device) => device.deviceId === entry.deviceId),
    ) ?? SYSTEM_DEFAULT
  );
}

/** The `deviceId` to record from, or an empty string for System default. */
export function preferredMicrophoneId(
  order: ReadonlyArray<MicrophoneEntry>,
  devices: ReadonlyArray<BrowserMicrophone>,
): string {
  const entry = preferredMicrophone(order, devices);
  return entry.kind === "device" ? entry.deviceId : "";
}

/** Moves an entry to the top, adding it when it is not listed yet. */
export function preferMicrophone(
  order: ReadonlyArray<MicrophoneEntry>,
  entry: MicrophoneEntry,
): ReadonlyArray<MicrophoneEntry> {
  const key = microphoneEntryKey(entry);
  const existing = order.find((candidate) => microphoneEntryKey(candidate) === key);
  return [existing ?? entry, ...order.filter((candidate) => microphoneEntryKey(candidate) !== key)];
}

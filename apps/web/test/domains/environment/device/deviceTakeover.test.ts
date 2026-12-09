import { DeviceHostId, DeviceId } from "@exodus/contracts/workspace";
import { describe, expect, it } from "vite-plus/test";

import {
  currentConnectionSessionId,
  deviceControlOffers,
  deviceControlPhase,
  findDeviceControlEntry,
  preferredControlEntry,
  type DeviceControlPhaseInput,
} from "~/domains/environment/device/deviceTakeover";

const deviceId = DeviceId.make("device-1");
const hostId = DeviceHostId.make("host-1");
const selfId = "session-self";
const otherId = "session-other";
const noActions = { take: false, release: false, retryCleanup: false, cancelHandoff: false };

function phase(patch: Partial<DeviceControlPhaseInput> & Pick<DeviceControlPhaseInput, "entry">) {
  return deviceControlPhase({
    snapshotKnown: true,
    selfSessionId: selfId,
    requestPending: false,
    ...patch,
  });
}

describe("device control phases", () => {
  it("follows a takeover from the request through confirmation and hand-back", () => {
    const empty = phase({ entry: null });
    expect(empty).toBe("agent");
    expect(deviceControlOffers(empty)).toEqual({ ...noActions, take: true });

    const requesting = phase({ entry: null, requestPending: true });
    expect(requesting).toBe("waiting");
    expect(deviceControlOffers(requesting, true)).toEqual(noActions);

    const confirmed = phase({
      entry: { deviceId, hostId, controllerId: selfId, epoch: 1 },
    });
    expect(confirmed).toBe("you");
    expect(deviceControlOffers(confirmed)).toEqual({ ...noActions, release: true });
    const commanded = { deviceId, hostId, controllerId: selfId, epoch: 4 };
    const live = { deviceId, hostId, controllerId: null, epoch: 5 };
    expect(preferredControlEntry(live, commanded)).toEqual(live);
    expect(preferredControlEntry(null, commanded)).toEqual(commanded);

    const released = phase({
      entry: { deviceId, hostId, controllerId: null, epoch: 2 },
    });
    expect(released).toBe("agent");
    expect(deviceControlOffers(released)).toEqual({ ...noActions, take: true });
  });

  it("offers retry or cancel after this user is seated and launcher cleanup stays pending", () => {
    const seated = {
      deviceId,
      hostId,
      controllerId: selfId,
      epoch: 1,
      handoff: "pending" as const,
    };
    const inFlight = phase({ entry: null, requestPending: true });
    expect(inFlight).toBe("waiting");
    expect(deviceControlOffers(inFlight, true)).toEqual(noActions);

    const pending = phase({ entry: seated });
    expect(pending).toBe("cleanup");
    expect(deviceControlOffers(pending)).toEqual({
      take: false,
      release: false,
      retryCleanup: true,
      cancelHandoff: true,
    });

    const retrying = phase({ entry: seated, requestPending: true });
    expect(retrying).toBe("cleanup");
    expect(deviceControlOffers(retrying, true)).toEqual(noActions);

    const retried = phase({ entry: { deviceId, hostId, controllerId: selfId, epoch: 1 } });
    expect(retried).toBe("you");
    expect(deviceControlOffers(retried).release).toBe(true);
    expect(deviceControlOffers(retried).retryCleanup).toBe(false);

    const cancelled = phase({ entry: { deviceId, hostId, controllerId: null, epoch: 2 } });
    expect(cancelled).toBe("agent");
    expect(deviceControlOffers(cancelled).take).toBe(true);
    expect(deviceControlOffers(cancelled).cancelHandoff).toBe(false);

    expect(
      phase({
        entry: { deviceId, hostId, controllerId: selfId, epoch: 1 },
        snapshotHandoff: "pending",
      }),
    ).toBe("cleanup");
  });

  it("keeps a second window from handing back a device someone else holds", () => {
    const held = {
      deviceId,
      hostId,
      controllerId: otherId,
      epoch: 2,
    };
    expect(findDeviceControlEntry([held], deviceId, hostId)).toEqual(held);
    expect(findDeviceControlEntry([held], deviceId, DeviceHostId.make("other"))).toBeNull();
    const otherWindow = phase({ entry: held });
    expect(otherWindow).toBe("another");
    expect(deviceControlOffers(otherWindow)).toEqual(noActions);
    expect(
      phase({
        entry: { ...held, handoff: "pending" },
        snapshotHandoff: "pending",
      }),
    ).toBe("another");
  });

  it("does not treat an unnamed holder as this connection", () => {
    expect(
      deviceControlPhase({
        snapshotKnown: false,
        selfSessionId: null,
        entry: null,
        requestPending: false,
      }),
    ).toBe("unknown");
    const unnamed = phase({
      selfSessionId: null,
      entry: { deviceId, hostId, controllerId: otherId, epoch: 1, handoff: "pending" },
    });
    expect(unnamed).toBe("waiting");
    expect(deviceControlOffers(unnamed)).toEqual(noActions);
    expect(
      currentConnectionSessionId([
        { sessionId: selfId, current: true },
        { sessionId: otherId, current: false },
      ]),
    ).toBe(selfId);
    expect(
      currentConnectionSessionId([
        { sessionId: selfId, current: true },
        { sessionId: otherId, current: true },
      ]),
    ).toBeNull();
  });
});

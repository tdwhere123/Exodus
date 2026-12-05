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

function phase(
  patch: Partial<DeviceControlPhaseInput> & Pick<DeviceControlPhaseInput, "entry">,
) {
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
    expect(deviceControlOffers(empty)).toEqual({ take: true, release: false });

    const requesting = phase({ entry: null, requestPending: true });
    expect(requesting).toBe("waiting");
    expect(deviceControlOffers(requesting)).toEqual({ take: false, release: false });

    const unconfirmed = phase({
      entry: { deviceId, hostId, controllerId: selfId, epoch: 1, handoff: "pending" },
    });
    expect(unconfirmed).toBe("waiting");
    expect(deviceControlOffers(unconfirmed).release).toBe(false);

    const confirmed = phase({
      entry: { deviceId, hostId, controllerId: selfId, epoch: 1 },
    });
    expect(confirmed).toBe("you");
    expect(deviceControlOffers(confirmed)).toEqual({ take: false, release: true });
    const commanded = { deviceId, hostId, controllerId: selfId, epoch: 4 };
    const live = { deviceId, hostId, controllerId: null, epoch: 5 };
    expect(preferredControlEntry(live, commanded)).toEqual(live);
    expect(preferredControlEntry(null, commanded)).toEqual(commanded);

    const released = phase({
      entry: { deviceId, hostId, controllerId: null, epoch: 2 },
    });
    expect(released).toBe("agent");
    expect(deviceControlOffers(released).release).toBe(false);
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
    expect(deviceControlOffers(otherWindow)).toEqual({ take: false, release: false });
    expect(
      phase({
        entry: { ...held, handoff: "pending" },
        snapshotHandoff: "pending",
      }),
    ).toBe("another");
  });

  it("does not treat an unnamed holder as this connection", () => {
    expect(deviceControlPhase({ snapshotKnown: false, selfSessionId: null, entry: null, requestPending: false })).toBe(
      "unknown",
    );
    expect(
      phase({
        selfSessionId: null,
        entry: { deviceId, hostId, controllerId: otherId, epoch: 1 },
      }),
    ).toBe("waiting");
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

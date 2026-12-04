import { DeviceHostId, DeviceId } from "@exodus/contracts/workspace";
import { describe, expect, it } from "vite-plus/test";

import {
  deviceControlPhase,
  findDeviceControlEntry,
} from "~/domains/environment/device/deviceTakeover";

const deviceId = DeviceId.make("device-1");
const hostId = DeviceHostId.make("host-1");

describe("device control phases", () => {
  it("treats an empty slot as agent-operable and a holder as human control", () => {
    expect(deviceControlPhase(false, null)).toBe("unknown");
    expect(deviceControlPhase(true, null)).toBe("agent");
    const held = {
      deviceId,
      hostId,
      controllerId: "session-9",
      epoch: 2,
    };
    expect(findDeviceControlEntry([held], deviceId, hostId)).toEqual(held);
    expect(deviceControlPhase(true, held)).toBe("another");
    expect(deviceControlPhase(true, { ...held, controllerId: null, handoff: "pending" })).toBe(
      "another",
    );
    expect(findDeviceControlEntry([held], deviceId, DeviceHostId.make("other"))).toBeNull();
  });
});

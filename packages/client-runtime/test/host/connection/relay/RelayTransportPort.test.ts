import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { ClientCapabilities } from "../../../../src/host/connection/index.ts";
import * as RelayTransportPort from "../../../../src/host/connection/relay/RelayTransportPort.ts";

describe("RelayTransportPort", () => {
  it.effect("provides explicit disabled transport state and capability defaults", () =>
    Effect.gen(function* () {
      const relay = yield* RelayTransportPort.RelayTransportPort;
      const cloudSession = yield* ClientCapabilities.CloudSession;
      const deviceIdentity = yield* ClientCapabilities.RelayDeviceIdentity;

      expect(yield* relay.isAvailable).toBe(false);
      expect((yield* relay.getState).mode).toBe("disabled");
      expect(Option.isNone(yield* relay.sessionIdentity)).toBe(true);
      expect(Option.isNone(yield* relay.deviceId)).toBe(true);
      expect(yield* relay.listDiscoveredEnvironments).toEqual([]);
      expect(Array.from(yield* Stream.runCollect(relay.credentialChanges))).toEqual([]);

      expect(Option.isNone(yield* cloudSession.identity)).toBe(true);
      expect(Option.isNone(yield* deviceIdentity.deviceId)).toBe(true);

      const tokenError = yield* Effect.flip(cloudSession.clerkToken);
      expect(tokenError._tag).toBe("ConnectionBlockedError");
      expect(tokenError.reason).toBe("authentication");

      const authError = yield* Effect.flip(
        relay.authorizeEnvironment({
          expectedEnvironmentId: EnvironmentId.make("env-1"),
        }),
      );
      expect(authError._tag).toBe("ConnectionBlockedError");
      expect(authError.reason).toBe("authentication");
    }).pipe(Effect.provide(RelayTransportPort.layerDisabledCapabilities)),
  );
});

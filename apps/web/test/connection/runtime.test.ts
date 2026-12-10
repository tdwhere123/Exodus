import {
  ClientCapabilities,
  ManagedRelay,
  RelayTransportPort,
} from "@exodus/client-runtime/host/connection";
import { afterEach, describe, expect, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Tracer from "effect/Tracer";
import { runtime } from "~/connection/effectRuntime";
import { setDelegate } from "~/observability/clientTracer";

afterEach(() => {
  setDelegate(null);
  vi.unstubAllGlobals();
});

describe("web connection runtime", () => {
  it("provides disabled RelayTransportPort capabilities and ManagedRelayDpopSigner while delegating spans locally", async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", fetchFn);
    const userSpans: Array<string> = [];

    setDelegate(
      Tracer.make({
        span(options) {
          userSpans.push(options.name);
          return new Tracer.NativeSpan(options);
        },
      }),
    );

    const state = await runtime.runPromise(
      Effect.gen(function* () {
        const relay = yield* RelayTransportPort.RelayTransportPort;
        const cloudSession = yield* ClientCapabilities.CloudSession;
        const deviceIdentity = yield* ClientCapabilities.RelayDeviceIdentity;
        const dpopSigner = yield* ManagedRelay.ManagedRelayDpopSigner;

        expect(yield* relay.isAvailable).toBe(false);
        expect(Option.isNone(yield* cloudSession.identity)).toBe(true);
        expect(Option.isNone(yield* deviceIdentity.deviceId)).toBe(true);
        expect(typeof dpopSigner.createProof).toBe("function");

        return yield* relay.getState;
      }).pipe(Effect.withSpan("user.work")),
    );

    expect(state.mode).toBe("disabled");
    expect(userSpans).toEqual(["user.work"]);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

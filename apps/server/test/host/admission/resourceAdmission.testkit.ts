import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import {
  DEFAULT_RESOURCE_ADMISSION_SETTINGS,
  type ResourceAdmissionSettings,
} from "@exodus/contracts/host";

import {
  make as makeAdmission,
  PhysicalResourceAdmission,
  type ResourceRequest,
} from "../../../src/host/admission/resourceAdmission.ts";
import {
  HostResources,
  toHostResourcesSnapshot,
  type ResourceSample,
} from "../../../src/host/perception/telemetry/HostResources.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";

import * as HostProcess from "@exodus/shared/HostProcess";
import {
  LinuxOperationScope,
  NativeOperationScope,
} from "../../../src/platform/process/scope/agentScope.ts";
import { nativeOperationScope } from "../../../src/platform/process/scope/nativeOperationScope.ts";
import { linuxOperationScope } from "../../../src/platform/process/scope/linuxOperationScope.ts";

// Parallel test hosts must never claim the user's machine-wide application lock.
export const layerNativeTestScope = Layer.succeed(NativeOperationScope, {
  ...nativeOperationScope,
  lockPhysicalDomain: async () => ({ close: async () => {} }),
});

export const makeTestAdmission = (
  lockPhysicalDomain: typeof linuxOperationScope.lockPhysicalDomain,
  drainOperationScope = linuxOperationScope.drainOperationScope,
) =>
  makeAdmission().pipe(
    Effect.provideService(HostProcess.Platform, "linux"),
    Effect.provideService(LinuxOperationScope, {
      ...linuxOperationScope,
      lockPhysicalDomain,
      drainOperationScope,
    }),
  );

export const makeEmptyAdmissionSnapshot = () =>
  SubscriptionRef.make<PhysicalResourceAdmission["Service"]["snapshot"]["value"]>({
    epoch: "test-admission",
    revision: 0,
    operations: [],
    notices: [],
    reservedBytes: 0,
    availableBytes: null,
    heavyAdmissionFreeSlots: null,
  });

/** Exercise the launch handshake with scripted admission decisions and real staging files. */
export const makeLaunchBroker = Effect.fn("LaunchFixture.makeBroker")(function* (
  decisions: Partial<
    Record<
      "launch" | "confirm" | "renew" | "finish",
      PhysicalResourceAdmission["Service"]["handle"]
    >
  > = {},
) {
  const snapshot = yield* makeEmptyAdmissionSnapshot();
  const requests: ResourceRequest[] = [];
  const broker = yield* PhysicalResourceAdmission.pipe(
    Effect.provide(
      Layer.mock(PhysicalResourceAdmission)({
        snapshot,
        handle: (request) =>
          Effect.suspend(() => {
            requests.push(request);
            switch (request.action) {
              case "reserve":
                return Effect.succeed({
                  status: 200,
                  epoch: "epoch",
                  operationId: "lease",
                  reason: "reserved",
                });
              case "finish":
                return (
                  decisions.finish?.(request) ?? Effect.succeed({ status: 200, reason: "terminal" })
                );
              case "launch":
                return (
                  decisions.launch?.(request) ??
                  Effect.succeed({ status: 200, directory: "/scope", reason: "launching" })
                );
              default:
                return (
                  decisions[request.action]?.(request) ??
                  Effect.die(`Unexpected resource request: ${request.action}`)
                );
            }
          }),
      }),
    ),
  );
  return { broker, requests };
});

export const layerAvailableHost = (() => {
  const GiB = 1024 ** 3;
  const latest = Clock.currentTimeMillis.pipe(
    Effect.map((sampledAt): ResourceSample => ({
      sampledAt,
      epoch: "sampler",
      revision: 1,
      freshness: "fresh",
      cpuCount: 4,
      cpuUtilization: 0.1,
      cpuAllowance: 4,
      totalMemoryBytes: 16 * GiB,
      availableMemoryBytes: 12 * GiB,
      guestTotalBytes: 16 * GiB,
      guestHeadroomBytes: 12 * GiB,
      memoryDomains: [{ path: "/parent", limitBytes: 16 * GiB, headroomBytes: 12 * GiB }],
      swapFreeBytes: null,
      memoryPressureAvg10: null,
      oomKills: null,
      provenance: {},
    })),
  );
  return Layer.succeed(HostResources, {
    read: latest.pipe(Effect.map(toHostResourcesSnapshot)),
    perception: {
      epoch: "sampler",
      latest,
      refresh: latest,
      history: latest.pipe(Effect.map((sample) => [sample])),
      setHeavyActivity: () => Effect.void,
    },
  });
})();

/** Real reservation state machine; only the OS sampler, cgroup I/O and host lock are fixtures. */
export const layerTestAdmission = (
  policy: ResourceAdmissionSettings = DEFAULT_RESOURCE_ADMISSION_SETTINGS,
  available = true,
) => {
  const GiB = 1024 ** 3;
  return Layer.effect(
    PhysicalResourceAdmission,
    makeTestAdmission(
      async () => (available ? { close: async () => undefined } : null),
      () => Effect.succeed({ empty: true, oomKilled: false }),
    ),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        layerAvailableHost,
        FileSystem.layerNoop({
          exists: () => Effect.succeed(true),
          readDirectory: () => Effect.succeed([]),
          makeDirectory: () => Effect.void,
          writeFileString: () => Effect.void,
          readFileString: (file) =>
            Effect.succeed(file.endsWith("/memory.max") ? String(GiB) : "memory"),
        }),
        Path.layer,
        ServerSettings.layerTest({ resourceAdmission: policy }),
      ),
    ),
  );
};

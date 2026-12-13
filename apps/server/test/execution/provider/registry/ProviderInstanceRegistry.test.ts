import * as ServerSecretStore from "../../../../src/access/secrets/ServerSecretStore.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import * as ServerSettings from "../../../../src/host/settings/serverSettings.ts";
import * as SecretResolver from "@exodus/secret-provider-core/server/SecretResolver";
import type { AnyProviderDriver, ProviderInstance } from "@exodus/provider-core/server/driver";
import {
  makeProviderInstanceRegistry,
  readProviderQuotas,
} from "../../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProviderDriverError } from "../../../../src/execution/provider/registry/Errors.ts";

const driverKind = ProviderDriverKind.make("pi");
const instanceId = ProviderInstanceId.make("pi");

const FakeConfig = Schema.Struct({ enabled: Schema.optionalKey(Schema.Boolean) });

const FakeDriver: AnyProviderDriver = {
  driverKind,
  metadata: { displayName: "Pi" },
  configSchema: FakeConfig,
  defaultConfig: () => ({}),
  create: (input) =>
    Effect.succeed({
      instanceId: input.instanceId,
      driverKind,
      continuationIdentity: { driverKind, continuationKey: input.instanceId },
      displayName: input.displayName,
      enabled: input.enabled,
      snapshot: {
        getSnapshot: Effect.succeed({
          instanceId: input.instanceId,
          driver: driverKind,
          status: "ready",
          enabled: input.enabled,
          installed: true,
          auth: { status: "authenticated" },
          checkedAt: "1970-01-01T00:00:00.000Z",
          version: "0.0.0",
          models: [],
          slashCommands: [],
          skills: [],
        }),
        refresh: Effect.succeed({
          instanceId: input.instanceId,
          driver: driverKind,
          status: "ready",
          enabled: input.enabled,
          installed: true,
          auth: { status: "authenticated" },
          checkedAt: "1970-01-01T00:00:00.000Z",
          version: "0.0.0",
          models: [],
          slashCommands: [],
          skills: [],
        }),
        streamChanges: Stream.empty,
        applyUsageLimits: () => Effect.void,
        resolveMaintenance: () =>
          Effect.fail(
            new ProviderDriverError({
              driver: driverKind,
              instanceId: input.instanceId,
              detail: "unused",
            }),
          ),
      },
      runtimeDriver: {} as ProviderInstance["runtimeDriver"],
      textGeneration: {} as ProviderInstance["textGeneration"],
    } as unknown as ProviderInstance),
};

const layerTest = Layer.mergeAll(
  ServerConfig.layerTest(process.cwd(), { prefix: "t3-provider-instance-registry-" }),
  ServerSettings.layerTest(),
  Layer.mock(SecretResolver.SecretResolver)({}),
  Layer.mock(ServerSecretStore.ServerSecretStore)({}),
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

it.effect("creates an enabled fake driver instance", () =>
  Effect.gen(function* () {
    const { registry } = yield* makeProviderInstanceRegistry({
      drivers: [FakeDriver],
      configMap: {
        [instanceId]: { driver: driverKind, enabled: true },
      },
    });
    const instance = yield* registry.getInstance(instanceId);
    expect(instance?.enabled).toBe(true);
    expect(instance?.driverKind).toBe(driverKind);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect(
  "queries only enabled registered instances and discards stale or cross-instance replies",
  () =>
    Effect.gen(function* () {
      const { registry } = yield* makeProviderInstanceRegistry({
        drivers: [FakeDriver],
        configMap: { [instanceId]: { driver: driverKind, enabled: true } },
      });
      const base = yield* registry.getInstance(instanceId);
      if (!base) return yield* Effect.die("Fake provider did not start.");
      const retired = ProviderInstanceId.make("pi-retired");
      const quota = {
        instanceId,
        providerId: "openrouter",
        limits: {
          checkedAt: "2026-12-13T10:00:00.000Z",
          windows: [],
          zeroSpendCap: true,
        },
      };
      const current = {
        ...base,
        readQuotas: Effect.succeed([quota, { ...quota, instanceId: retired }]),
      };
      const disabled = {
        ...base,
        enabled: false,
        readQuotas: Effect.die("disabled instance queried"),
      };
      const replaced = {
        ...base,
        instanceId: retired,
        readQuotas: Effect.succeed([{ ...quota, instanceId: retired }]),
      };
      let first = true;
      const rows = yield* readProviderQuotas({
        listInstances: Effect.sync(() => {
          const snapshot = first
            ? [current, disabled, replaced]
            : [current, disabled, { ...replaced }];
          first = false;
          return snapshot;
        }),
      });
      expect(rows).toEqual([quota]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

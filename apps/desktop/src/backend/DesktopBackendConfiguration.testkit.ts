import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import * as DesktopBackendConfiguration from "./DesktopBackendConfiguration.ts";
import * as DesktopShellEnvironment from "../shell/DesktopShellEnvironment.ts";
import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopServerExposure from "./DesktopServerExposure.ts";
import * as DesktopState from "../app/DesktopState.ts";

const layerShellEnvironment = (prepared = true) =>
  Layer.succeed(DesktopShellEnvironment.DesktopShellEnvironment, {
    installIntoProcess: Effect.succeed(prepared),
    awaitDiscovery: Effect.succeed(prepared),
    awaitUserShellDiscovery: Effect.succeed(prepared),
    discoveryFinished: Effect.succeed(true),
    updates: Stream.empty,
  });

const MOCK_SAFE_STORAGE_PREFIX = "mock-enc:";

const layerMockSafeStorage = (options?: {
  readonly available?: boolean;
  readonly failDecrypt?: boolean;
}) =>
  Layer.succeed(ElectronSafeStorage.ElectronSafeStorage, {
    isEncryptionAvailable: Effect.succeed(options?.available ?? true),
    encryptString: (value) =>
      Effect.succeed(
        new TextEncoder().encode(
          `${MOCK_SAFE_STORAGE_PREFIX}${Buffer.from(value, "utf8").toString("hex")}`,
        ),
      ),
    decryptString: (bytes) => {
      if (options?.failDecrypt) {
        return Effect.fail(
          new ElectronSafeStorage.ElectronSafeStorageDecryptError({
            cause: new Error("simulated decrypt failure"),
          }),
        );
      }
      const text = new TextDecoder().decode(bytes);
      if (!text.startsWith(MOCK_SAFE_STORAGE_PREFIX)) {
        return Effect.fail(
          new ElectronSafeStorage.ElectronSafeStorageDecryptError({
            cause: new Error("invalid mock ciphertext"),
          }),
        );
      }
      return Effect.succeed(
        Buffer.from(text.slice(MOCK_SAFE_STORAGE_PREFIX.length), "hex").toString("utf8"),
      );
    },
    selectedStorageBackend: Effect.succeedNone,
  } satisfies ElectronSafeStorage.ElectronSafeStorage["Service"]);

export const layerBackendConfiguration = (
  prepared = true,
  safeStorageOptions?: { readonly available?: boolean; readonly failDecrypt?: boolean },
) =>
  DesktopBackendConfiguration.layer.pipe(
    Layer.provide(layerShellEnvironment(prepared)),
    Layer.provide(DesktopState.layer),
    Layer.provide(layerMockSafeStorage(safeStorageOptions)),
  );

export const layerServerExposure = Layer.succeed(DesktopServerExposure.DesktopServerExposure, {
  getState: Effect.die("unexpected getState"),
  backendConfig: Effect.succeed({
    port: 4888,
    bindHost: "0.0.0.0",
    httpBaseUrl: new URL("http://127.0.0.1:4888"),
    tailscaleServeEnabled: true,
    tailscaleServePort: 8443,
  }),
  configureFromSettings: () => Effect.die("unexpected configureFromSettings"),
  setMode: () => Effect.die("unexpected setMode"),
  setTailscaleServeEnabled: () => Effect.die("unexpected setTailscaleServeEnabled"),
  getAdvertisedEndpoints: Effect.succeed([]),
} satisfies DesktopServerExposure.DesktopServerExposure["Service"]);

export function layerEnvironment(
  baseDir: string,
  options?: {
    readonly appPath?: string;
    readonly dirname?: string;
    readonly isPackaged?: boolean;
    readonly devServerUrl?: string;
    readonly platform?: NodeJS.Platform;
    readonly resourcesPath?: string;
    readonly appVersion?: string;
    readonly processArch?: NodeJS.Architecture;
    readonly otlpTracesUrl?: string;
    readonly otlpMetricsUrl?: string;
    readonly otlpLogsUrl?: string;
  },
) {
  return DesktopEnvironment.layer({
    dirname: options?.dirname ?? "/repo/apps/desktop/src",
    homeDirectory: baseDir,
    platform: options?.platform ?? "darwin",
    processArch: options?.processArch ?? "x64",
    appVersion: options?.appVersion ?? "1.2.3",
    appPath: options?.appPath ?? "/repo",
    isPackaged: options?.isPackaged ?? true,
    resourcesPath: options?.resourcesPath ?? "/missing/resources",
    runningUnderArm64Translation: false,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        DesktopConfig.layerTest({
          EXODUS_HOME: baseDir,
          EXODUS_PORT: "9999",
          EXODUS_MODE: "desktop",
          EXODUS_DESKTOP_LAN_HOST: "192.168.1.50",
          VITE_DEV_SERVER_URL: options?.devServerUrl,
          EXODUS_OTLP_TRACES_URL: options?.otlpTracesUrl,
          EXODUS_OTLP_METRICS_URL: options?.otlpMetricsUrl,
          EXODUS_OTLP_LOGS_URL: options?.otlpLogsUrl,
        }),
      ),
    ),
  );
}

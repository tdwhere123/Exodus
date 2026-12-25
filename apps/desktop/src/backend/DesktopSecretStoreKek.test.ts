import * as HostProcess from "@exodus/shared/HostProcess";
import {
  layerBackendConfiguration,
  layerServerExposure,
  layerEnvironment,
} from "./DesktopBackendConfiguration.testkit.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Path from "effect/Path";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopBackendConfiguration from "./DesktopBackendConfiguration.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopWslEnvironment from "../wsl/DesktopWslEnvironment.ts";
import * as DesktopWslServerTree from "../wsl/DesktopWslServerTree.ts";

describe("DesktopSecretStoreKek", () => {
  it.effect(
    "persists an ElectronSafeStorage-protected secretStoreKek on first launch and reuses it across restarts",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-desktop-kek-reuse-",
        });

        const runResolve = () =>
          Effect.gen(function* () {
            const configuration = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;
            const environment = yield* DesktopEnvironment.DesktopEnvironment;
            const config = yield* configuration.resolvePrimary;
            return { config, stateDir: environment.stateDir };
          }).pipe(
            Effect.provide(
              layerBackendConfiguration().pipe(
                Layer.provideMerge(layerServerExposure),
                Layer.provideMerge(DesktopAppSettings.layerTest()),
                Layer.provideMerge(DesktopWslServerTree.layerTest()),
                Layer.provideMerge(DesktopWslEnvironment.layerTest()),
                Layer.provideMerge(layerEnvironment(baseDir)),
              ),
            ),
          );

        const first = yield* runResolve();
        const firstKek = first.config.bootstrap.secretStoreKek;
        assert.isDefined(firstKek);
        assert.match(firstKek!, /^[A-Za-z0-9+/]{43}=$/);
        assert.equal(Buffer.from(firstKek!, "base64").byteLength, 32);
        // Never leak KEK into child process env or argv.
        assert.notInclude(JSON.stringify(first.config.env), firstKek!);
        assert.notInclude(JSON.stringify(first.config.args), firstKek!);

        const kekPath = path.join(first.stateDir, "secret-kek.enc");
        const diskBytes = yield* fileSystem.readFile(kekPath);
        assert.isFalse(Buffer.from(diskBytes).includes(Buffer.from(firstKek!)));
        if ((yield* HostProcess.Platform) !== "win32") {
          assert.equal((yield* fileSystem.stat(kekPath)).mode & 0o777, 0o600);
        }

        // Second fresh startup on the same baseDir must reuse the exact same KEK.
        const second = yield* runResolve();
        assert.equal(second.config.bootstrap.secretStoreKek, firstKek);
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect(
    "starts the backend without a bootstrap secretStoreKek when ElectronSafeStorage encryption is unavailable",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-desktop-kek-unavail-",
        });

        yield* Effect.gen(function* () {
          const configuration = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;
          const environment = yield* DesktopEnvironment.DesktopEnvironment;

          // The backend still starts; the server encrypts with its own 0600 local KEK.
          const primary = yield* configuration.resolvePrimary;
          assert.isUndefined(primary.bootstrap.secretStoreKek);

          const wsl = yield* configuration.resolveWsl({ port: 3773, distro: null });
          assert.isUndefined(wsl.bootstrap.secretStoreKek);

          const kekPath = path.join(environment.stateDir, "secret-kek.enc");
          assert.isFalse(yield* fileSystem.exists(kekPath));
        }).pipe(
          Effect.provide(
            layerBackendConfiguration(true, { available: false }).pipe(
              Layer.provideMerge(layerServerExposure),
              Layer.provideMerge(DesktopAppSettings.layerTest()),
              Layer.provideMerge(DesktopWslServerTree.layerTest()),
              Layer.provideMerge(DesktopWslEnvironment.layerTest()),
              Layer.provideMerge(layerEnvironment(baseDir)),
            ),
          ),
        );
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect(
    "fails without overwriting an existing unreadable secret-kek.enc when decryption fails",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-desktop-kek-corrupt-",
        });

        const sentinel = new TextEncoder().encode("existing-encrypted-kek-bytes");

        yield* Effect.gen(function* () {
          const environment = yield* DesktopEnvironment.DesktopEnvironment;
          const kekPath = path.join(environment.stateDir, "secret-kek.enc");
          yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true });
          yield* fileSystem.writeFile(kekPath, sentinel);

          const configuration = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;
          const error = yield* Effect.flip(configuration.resolvePrimary);

          assert.instanceOf(error, PlatformError.PlatformError);
          assert.include(error.message, "persisted-key-unreadable");
          assert.notInclude(error.message, "existing-encrypted-kek-bytes");
          assert.deepEqual(Uint8Array.from(yield* fileSystem.readFile(kekPath)), sentinel);
        }).pipe(
          Effect.provide(
            layerBackendConfiguration(true, { available: true, failDecrypt: true }).pipe(
              Layer.provideMerge(layerServerExposure),
              Layer.provideMerge(DesktopAppSettings.layerTest()),
              Layer.provideMerge(DesktopWslServerTree.layerTest()),
              Layer.provideMerge(DesktopWslEnvironment.layerTest()),
              Layer.provideMerge(layerEnvironment(baseDir)),
            ),
          ),
        );
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );
});

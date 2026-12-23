import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as PlatformError from "effect/PlatformError";

import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import * as ServerSecretStore from "../../../src/access/secrets/ServerSecretStore.ts";

const layerServerConfig = () =>
  ServerConfig.layerTest(process.cwd(), { prefix: "t3-secret-store-test-" });

const layerServerSecretStore = () => Layer.provide(ServerSecretStore.layer, layerServerConfig());

const layerServerConfigWithKek = (
  baseDirOrPrefix: string | { readonly prefix: string },
  kek?: Uint8Array,
) =>
  Layer.effect(
    ServerConfig.ServerConfig,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      return ServerConfig.make({
        ...config,
        ...(kek !== undefined ? { secretStoreKek: Redacted.make(kek) } : {}),
      });
    }),
  ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), baseDirOrPrefix)));

const layerEncryptedServerSecretStore = (
  baseDirOrPrefix: string | { readonly prefix: string },
  kek?: Uint8Array,
) => Layer.provide(ServerSecretStore.layer, layerServerConfigWithKek(baseDirOrPrefix, kek));

const layerPermissionDeniedFileSystem = Layer.effect(
  FileSystem.FileSystem,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;

    return {
      ...fileSystem,
      readFile: (path) =>
        Effect.fail(
          PlatformError.systemError({
            _tag: "PermissionDenied",
            module: "FileSystem",
            method: "readFile",
            pathOrDescriptor: path,
            description: "Permission denied while reading secret file.",
          }),
        ),
    } satisfies FileSystem.FileSystem;
  }),
).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const layerPermissionDeniedSecretStore = () =>
  ServerSecretStore.layer.pipe(
    Layer.provide(layerServerConfig()),
    Layer.provideMerge(layerPermissionDeniedFileSystem),
  );

const layerRenameFailureFileSystem = Layer.effect(
  FileSystem.FileSystem,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;

    return {
      ...fileSystem,
      rename: (from, to) =>
        Effect.fail(
          PlatformError.systemError({
            _tag: "PermissionDenied",
            module: "FileSystem",
            method: "rename",
            pathOrDescriptor: `${String(from)} -> ${String(to)}`,
            description: "Permission denied while persisting secret file.",
          }),
        ),
    } satisfies FileSystem.FileSystem;
  }),
).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const layerRenameFailureSecretStore = () =>
  ServerSecretStore.layer.pipe(
    Layer.provide(layerServerConfig()),
    Layer.provideMerge(layerRenameFailureFileSystem),
  );

const layerConcurrentReadMissFileSystem = Layer.effect(
  FileSystem.FileSystem,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const readCountRef = yield* Ref.make(0);
    const readBarrier = yield* Deferred.make<void>();

    return {
      ...fileSystem,
      readFile: (path) =>
        /[\\/]session-signing-key\.bin$/.test(String(path))
          ? Ref.updateAndGet(readCountRef, (count) => count + 1).pipe(
              Effect.flatMap((count) => {
                if (count > 2) {
                  return fileSystem.readFile(path);
                }
                return Effect.gen(function* () {
                  if (count === 2) {
                    yield* Deferred.succeed(readBarrier, void 0);
                  }
                  yield* Deferred.await(readBarrier);
                  return yield* PlatformError.systemError({
                    _tag: "NotFound",
                    module: "FileSystem",
                    method: "readFile",
                    pathOrDescriptor: String(path),
                    description: "Secret file does not exist yet.",
                  });
                });
              }),
            )
          : fileSystem.readFile(path),
    } satisfies FileSystem.FileSystem;
  }),
).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const layerConcurrentCreateSecretStore = () =>
  ServerSecretStore.layer.pipe(
    Layer.provide(layerServerConfig()),
    Layer.provideMerge(layerConcurrentReadMissFileSystem),
  );

// Both callers read the empty secret before either repairs it, and the second removal of the
// secret file waits until the first caller has returned its key.
const layerConcurrentEmptyRepairFileSystem = (firstReturned: Deferred.Deferred<void>) =>
  Layer.effect(
    FileSystem.FileSystem,
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const readCountRef = yield* Ref.make(0);
      const removeCountRef = yield* Ref.make(0);
      const readBarrier = yield* Deferred.make<void>();
      const isSecretPath = (path: string) => /[\\/]session-signing-key\.bin$/.test(path);

      return {
        ...fileSystem,
        readFile: (path) =>
          isSecretPath(path)
            ? Ref.updateAndGet(readCountRef, (count) => count + 1).pipe(
                Effect.flatMap((count) =>
                  count > 2
                    ? fileSystem.readFile(path)
                    : Effect.gen(function* () {
                        if (count === 2) {
                          yield* Deferred.succeed(readBarrier, void 0);
                        }
                        yield* Deferred.await(readBarrier);
                        return yield* fileSystem.readFile(path);
                      }),
                ),
              )
            : fileSystem.readFile(path),
        remove: (path, options) =>
          isSecretPath(path)
            ? Ref.updateAndGet(removeCountRef, (count) => count + 1).pipe(
                Effect.flatMap((count) =>
                  count > 1 ? Deferred.await(firstReturned) : Effect.void,
                ),
                Effect.flatMap(() => fileSystem.remove(path, options)),
              )
            : fileSystem.remove(path, options),
      } satisfies FileSystem.FileSystem;
    }),
  ).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const layerConcurrentEmptyRepairSecretStore = (firstReturned: Deferred.Deferred<void>) =>
  ServerSecretStore.layer.pipe(
    Layer.provide(layerServerConfig()),
    Layer.provideMerge(layerConcurrentEmptyRepairFileSystem(firstReturned)),
  );

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("ServerSecretStore.layer", (it) => {
  it.effect("reuses an existing secret instead of regenerating it", () =>
    Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;

      const first = yield* secretStore.getOrCreateRandom("session-signing-key", 32);
      const second = yield* secretStore.getOrCreateRandom("session-signing-key", 32);

      assert.deepEqual(Array.from(second), Array.from(first));
    }).pipe(Effect.provide(layerServerSecretStore())),
  );

  it.effect("refuses a name that would leave the secrets directory", () =>
    Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;
      const value = new TextEncoder().encode("planted");
      for (const name of ["marker-x/../session-signing-key", "marker-x\\..\\session-signing-key"]) {
        for (const write of [secretStore.create, secretStore.set]) {
          assert.equal((yield* write(name, value).pipe(Effect.flip))._tag, "SecretStoreNameError");
        }
        assert.equal((yield* secretStore.get(name).pipe(Effect.flip))._tag, "SecretStoreNameError");
        assert.equal(
          (yield* secretStore.remove(name).pipe(Effect.flip))._tag,
          "SecretStoreNameError",
        );
      }
      assert.isTrue(Option.isNone(yield* secretStore.get("session-signing-key")));
    }).pipe(Effect.provide(layerServerSecretStore())),
  );

  it.effect("replaces an empty persisted secret with a fresh random one", () =>
    Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;
      yield* secretStore.set("session-signing-key", new Uint8Array());

      const secret = yield* secretStore.getOrCreateRandom("session-signing-key", 32);
      const persisted = yield* secretStore.get("session-signing-key");

      assert.equal(secret.byteLength, 32);
      assert.deepEqual(Array.from(Option.getOrThrow(persisted)), Array.from(secret));
    }).pipe(Effect.provide(layerServerSecretStore())),
  );

  it.effect("keeps the repaired secret when concurrent callers find it empty", () =>
    Effect.gen(function* () {
      const firstReturned = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const secretStore = yield* ServerSecretStore.ServerSecretStore;
        yield* secretStore.set("session-signing-key", new Uint8Array());
        const getOrCreate = secretStore
          .getOrCreateRandom("session-signing-key", 32)
          .pipe(Effect.tap(() => Deferred.succeed(firstReturned, void 0)));

        const [first, second] = yield* Effect.all([getOrCreate, getOrCreate], {
          concurrency: "unbounded",
        });
        const persisted = Option.getOrThrow(yield* secretStore.get("session-signing-key"));

        assert.deepEqual(Array.from(first), Array.from(persisted));
        assert.deepEqual(Array.from(second), Array.from(persisted));
      }).pipe(Effect.provide(layerConcurrentEmptyRepairSecretStore(firstReturned)));
    }),
  );

  it.effect("returns the persisted secret when concurrent creators race", () =>
    Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;

      const [first, second] = yield* Effect.all(
        [
          secretStore.getOrCreateRandom("session-signing-key", 32),
          secretStore.getOrCreateRandom("session-signing-key", 32),
        ],
        { concurrency: "unbounded" },
      );
      const persisted = yield* secretStore.get("session-signing-key");
      const persistedBytes = Option.getOrThrow(persisted);

      assert.deepEqual(Array.from(first), Array.from(persistedBytes));
      assert.deepEqual(Array.from(second), Array.from(persistedBytes));
    }).pipe(Effect.provide(layerConcurrentCreateSecretStore())),
  );

  it.effect("propagates read failures other than missing-file errors", () =>
    Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;

      const error = yield* Effect.flip(secretStore.getOrCreateRandom("session-signing-key", 32));

      assert.instanceOf(error, ServerSecretStore.SecretStoreReadError);
      assert.include(error.message, "Failed to read secret session-signing-key.");
      assert.instanceOf(error.cause, PlatformError.PlatformError);
      assert.equal((error.cause as PlatformError.PlatformError).reason._tag, "PermissionDenied");
    }).pipe(Effect.provide(layerPermissionDeniedSecretStore())),
  );

  it.effect("propagates write failures and removes the unpublished temporary file", () =>
    Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;
      const fs = yield* FileSystem.FileSystem;

      const error = yield* Effect.flip(
        secretStore.set("session-signing-key", Uint8Array.from([1, 2, 3])),
      );

      assert.instanceOf(error, ServerSecretStore.SecretStorePersistError);
      assert.include(error.message, "Failed to persist secret session-signing-key.");
      assert.instanceOf(error.cause, PlatformError.PlatformError);
      assert.equal((error.cause as PlatformError.PlatformError).reason._tag, "PermissionDenied");
      assert.deepEqual(yield* fs.readDirectory(secretStore.directory!), []);
    }).pipe(Effect.provide(layerRenameFailureSecretStore())),
  );

  it.effect(
    "writes owner-only secrets and removes the temporary file when an overwrite is interrupted",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const staged = yield* Deferred.make<string>();
        let pauseRename = false;
        const layerStore = layerServerSecretStore().pipe(
          Layer.provide(
            Layer.succeed(FileSystem.FileSystem, {
              ...fs,
              rename: (from, to) =>
                pauseRename
                  ? Deferred.succeed(staged, from).pipe(Effect.andThen(Effect.never))
                  : fs.rename(from, to),
            }),
          ),
        );

        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          const directory = store.directory!;
          const original = Uint8Array.of(1, 2, 3);
          const finalPath = path.join(directory, "example.bin");
          yield* store.set("example", original);
          const checkMode = (yield* HostProcess.Platform) !== "win32";
          if (checkMode) assert.equal((yield* fs.stat(finalPath)).mode & 0o777, 0o600);

          pauseRename = true;
          const overwrite = yield* store
            .set("example", Uint8Array.of(4, 5, 6))
            .pipe(Effect.forkScoped);
          const tempPath = yield* Deferred.await(staged);
          if (checkMode) assert.equal((yield* fs.stat(tempPath)).mode & 0o777, 0o600);
          yield* Fiber.interrupt(overwrite);

          assert.deepEqual(yield* fs.readDirectory(directory), ["example.bin"]);
          assert.deepEqual(yield* store.get("example"), Option.some(original));
        }).pipe(Effect.provide(layerStore));
      }),
  );

  it.effect("encrypts secrets on disk with EXS1 AES-256-GCM envelope when KEK is configured", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const kek = Uint8Array.from({ length: 32 }, (_, idx) => (idx * 7 + 11) & 0xff);
      const plaintext = new TextEncoder().encode("oauth-refresh-token-super-secret-value");

      yield* Effect.gen(function* () {
        const store = yield* ServerSecretStore.ServerSecretStore;
        yield* store.set("google-oauth", plaintext);

        const rawOnDisk = yield* fs.readFile(path.join(store.directory!, "google-oauth.bin"));
        assert.equal(new TextDecoder().decode(rawOnDisk.subarray(0, 4)), "EXS1");
        assert.equal(rawOnDisk[4], 0x01);
        assert.isAbove(rawOnDisk.byteLength, 33);
        assert.isFalse(
          Buffer.from(rawOnDisk).includes(Buffer.from("oauth-refresh-token-super-secret-value")),
        );

        const loaded = yield* store.get("google-oauth");
        assert.deepEqual(loaded, Option.some(plaintext));

        const randomKey = yield* store.getOrCreateRandom("session-signing-key", 32);
        const rawRandomOnDisk = yield* fs.readFile(
          path.join(store.directory!, "session-signing-key.bin"),
        );
        assert.equal(new TextDecoder().decode(rawRandomOnDisk.subarray(0, 4)), "EXS1");
        assert.isFalse(Buffer.from(rawRandomOnDisk).includes(Buffer.from(randomKey)));
        assert.deepEqual(yield* store.get("session-signing-key"), Option.some(randomKey));
      }).pipe(
        Effect.provide(layerEncryptedServerSecretStore({ prefix: "t3-secret-store-enc-" }, kek)),
      );
    }),
  );

  it.effect(
    "reads legacy plaintext .bin without mutating disk and upgrades to EXS1 envelope on next write",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({
          prefix: "t3-secret-store-migrate-",
        });
        const kek = Uint8Array.from({ length: 32 }, (_, idx) => (idx * 13 + 5) & 0xff);
        const legacyPlaintext = new TextEncoder().encode("legacy-plaintext-token");
        const updatedPlaintext = new TextEncoder().encode("upgraded-secret-token");

        // Write legacy plaintext without KEK.
        let secretPath = "";
        yield* Effect.gen(function* () {
          const legacyStore = yield* ServerSecretStore.ServerSecretStore;
          secretPath = path.join(legacyStore.directory!, "legacy-oauth.bin");
          yield* legacyStore.set("legacy-oauth", legacyPlaintext);
        }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir)));

        const beforeUpgrade = yield* fs.readFile(secretPath);
        assert.deepEqual(Uint8Array.from(beforeUpgrade), legacyPlaintext);

        // Read with KEK enabled: transparent read compatibility, no write on read.
        yield* Effect.gen(function* () {
          const encryptedStore = yield* ServerSecretStore.ServerSecretStore;
          const loadedLegacy = yield* encryptedStore.get("legacy-oauth");
          assert.deepEqual(loadedLegacy, Option.some(legacyPlaintext));

          const afterReadOnly = yield* fs.readFile(secretPath);
          assert.deepEqual(Uint8Array.from(afterReadOnly), legacyPlaintext);

          // Next write upgrades to EXS1 envelope.
          yield* encryptedStore.set("legacy-oauth", updatedPlaintext);
          const afterUpgrade = yield* fs.readFile(secretPath);
          assert.equal(new TextDecoder().decode(afterUpgrade.subarray(0, 4)), "EXS1");
          assert.isFalse(Buffer.from(afterUpgrade).includes(Buffer.from("upgraded-secret-token")));

          const loadedUpgraded = yield* encryptedStore.get("legacy-oauth");
          assert.deepEqual(loadedUpgraded, Option.some(updatedPlaintext));
        }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir, kek)));
      }),
  );

  it.effect(
    "rejects tampered ciphertext, tampered auth tag, cross-file AAD substitution, wrong KEK, and missing KEK without leaking secrets",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({
          prefix: "t3-secret-store-tamper-",
        });
        const kek = Uint8Array.from({ length: 32 }, (_, idx) => (idx * 3 + 17) & 0xff);
        const wrongKek = Uint8Array.from({ length: 32 }, (_, idx) => (idx * 5 + 99) & 0xff);
        const kekBase64 = Buffer.from(kek).toString("base64");
        const wrongKekBase64 = Buffer.from(wrongKek).toString("base64");
        const secretValue = "do-not-leak-this-refresh-token-987654";
        const plaintext = new TextEncoder().encode(secretValue);

        let secretsDir = "";
        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          secretsDir = store.directory!;
          yield* store.set("slot-a", plaintext);

          // Cross-file substitution: copy slot-a.bin -> slot-b.bin (AAD mismatch).
          yield* fs.copyFile(
            path.join(secretsDir, "slot-a.bin"),
            path.join(secretsDir, "slot-b.bin"),
          );
          const aadErr = yield* Effect.flip(store.get("slot-b"));
          assert.instanceOf(aadErr, ServerSecretStore.SecretStoreDecodeError);
          const aadErrText = `${aadErr.message} ${String(aadErr.cause)}`;
          assert.notInclude(aadErrText, secretValue);
          assert.notInclude(aadErrText, kekBase64);

          // Tamper ciphertext byte.
          const originalBytes = Uint8Array.from(
            yield* fs.readFile(path.join(secretsDir, "slot-a.bin")),
          );
          const tamperedCipher = Uint8Array.from(originalBytes);
          tamperedCipher[tamperedCipher.byteLength - 1] ^= 0x01;
          yield* fs.writeFile(path.join(secretsDir, "tampered-cipher.bin"), tamperedCipher);
          yield* fs.writeFile(path.join(secretsDir, "slot-a.bin"), tamperedCipher);
          const cipherErr = yield* Effect.flip(store.get("slot-a"));
          assert.instanceOf(cipherErr, ServerSecretStore.SecretStoreDecodeError);
          assert.notInclude(`${cipherErr.message} ${String(cipherErr.cause)}`, secretValue);
          assert.notInclude(`${cipherErr.message} ${String(cipherErr.cause)}`, kekBase64);

          // Tamper AuthTag byte (offset 17..32).
          const tamperedTag = Uint8Array.from(originalBytes);
          tamperedTag[20] ^= 0xff;
          yield* fs.writeFile(path.join(secretsDir, "slot-a.bin"), tamperedTag);
          const tagErr = yield* Effect.flip(store.get("slot-a"));
          assert.instanceOf(tagErr, ServerSecretStore.SecretStoreDecodeError);

          // Restore valid envelope for wrong-KEK / missing-KEK checks.
          yield* fs.writeFile(path.join(secretsDir, "slot-a.bin"), originalBytes);
        }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir, kek)));

        // Wrong KEK must fail cleanly without leaking keys or plaintext.
        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          const wrongKekErr = yield* Effect.flip(store.get("slot-a"));
          assert.instanceOf(wrongKekErr, ServerSecretStore.SecretStoreDecodeError);
          const text = `${wrongKekErr.message} ${String(wrongKekErr.cause)}`;
          assert.notInclude(text, secretValue);
          assert.notInclude(text, kekBase64);
          assert.notInclude(text, wrongKekBase64);
        }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir, wrongKek)));

        // Missing KEK must refuse to return EXS1 ciphertext as plaintext.
        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          const missingKekErr = yield* Effect.flip(store.get("slot-a"));
          assert.instanceOf(missingKekErr, ServerSecretStore.SecretStoreDecodeError);
        }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir)));
      }),
  );

  it.effect("fails fast when configured KEK is not 32 bytes", () =>
    Effect.gen(function* () {
      const shortKek = Uint8Array.from([1, 2, 3, 4]);
      const error = yield* Effect.flip(
        ServerSecretStore.make.pipe(
          Effect.provide(
            layerServerConfigWithKek({ prefix: "t3-secret-store-bad-kek-" }, shortKek),
          ),
        ),
      );
      assert.instanceOf(error, ServerSecretStore.SecretStoreSecureError);
      assert.notInclude(
        `${error.message} ${String(error.cause)}`,
        Buffer.from(shortKek).toString("base64"),
      );
    }),
  );
});

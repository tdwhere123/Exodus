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
import * as SecretStoreKeyring from "../../../src/access/secrets/SecretStoreKeyring.ts";
import * as ServerSecretStore from "../../../src/access/secrets/ServerSecretStore.ts";

// Writes require a KEK (fail closed), so the general-purpose store fixtures run encrypted.
const TEST_KEK = Uint8Array.from({ length: 32 }, (_, idx) => (idx * 11 + 1) & 0xff);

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
        // An omitted KEK models a server started outside the desktop bootstrap.
        secretStoreKek: kek !== undefined ? Redacted.make(kek) : undefined,
      });
    }),
  ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), baseDirOrPrefix)));

const layerEncryptedServerSecretStore = (
  baseDirOrPrefix: string | { readonly prefix: string },
  kek?: Uint8Array,
) => Layer.provide(ServerSecretStore.layer, layerServerConfigWithKek(baseDirOrPrefix, kek));

const layerServerSecretStore = () =>
  layerEncryptedServerSecretStore({ prefix: "t3-secret-store-test-" }, TEST_KEK);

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
    Layer.provide(layerServerConfigWithKek({ prefix: "t3-secret-store-test-" }, TEST_KEK)),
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
    Layer.provide(layerServerConfigWithKek({ prefix: "t3-secret-store-test-" }, TEST_KEK)),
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
    Layer.provide(layerServerConfigWithKek({ prefix: "t3-secret-store-test-" }, TEST_KEK)),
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
            ? // `set` first checks the existing file; that probe sees no file yet and is not a
              // caller read, so only successful reads take part in the barrier.
              fileSystem.readFile(path).pipe(
                Effect.flatMap((bytes) =>
                  Ref.updateAndGet(readCountRef, (count) => count + 1).pipe(
                    Effect.flatMap((count) =>
                      count > 2
                        ? Effect.succeed(bytes)
                        : Effect.gen(function* () {
                            if (count === 2) {
                              yield* Deferred.succeed(readBarrier, void 0);
                            }
                            yield* Deferred.await(readBarrier);
                            return bytes;
                          }),
                    ),
                  ),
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
    Layer.provide(layerServerConfigWithKek({ prefix: "t3-secret-store-test-" }, TEST_KEK)),
    Layer.provideMerge(layerConcurrentEmptyRepairFileSystem(firstReturned)),
  );

// Builds an EXS1 envelope exactly as the store does, for simulating older on-disk state.
const envelopeUnder = async (
  name: string,
  plaintext: Uint8Array,
  key: Uint8Array,
): Promise<Uint8Array> => {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const cryptoKey = await globalThis.crypto.subtle.importKey("raw", key, "AES-GCM", false, [
    "encrypt",
  ]);
  const sealed = new Uint8Array(
    await globalThis.crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv,
        additionalData: Buffer.from(`exodus:secret:v1:${name}`, "utf8"),
        tagLength: 128,
      },
      cryptoKey,
      plaintext,
    ),
  );
  // WebCrypto appends the 16-byte tag to the ciphertext; EXS1 stores it before.
  const tag = sealed.subarray(sealed.byteLength - 16);
  const ciphertext = sealed.subarray(0, sealed.byteLength - 16);
  return Uint8Array.from(
    Buffer.concat([Buffer.from("EXS1", "latin1"), Buffer.from([1]), iv, tag, ciphertext]),
  );
};

const layerBinRenameFailureFileSystem = Layer.effect(
  FileSystem.FileSystem,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    return {
      ...fileSystem,
      rename: (from, to) =>
        String(to).endsWith(".bin")
          ? Effect.fail(
              PlatformError.systemError({
                _tag: "PermissionDenied",
                module: "FileSystem",
                method: "rename",
                pathOrDescriptor: String(to),
                description: "Permission denied while replacing secret file.",
              }),
            )
          : fileSystem.rename(from, to),
    } satisfies FileSystem.FileSystem;
  }),
).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

// In-memory stand-in for the OS keyring; tests never touch the real user keyring.
const makeFakeKeyring = (options?: { readonly unavailable?: boolean }) => {
  const entries = new Map<string, Uint8Array>();
  const shape: SecretStoreKeyring.SecretStoreKeyringShape = {
    get: (account) =>
      Effect.sync((): SecretStoreKeyring.KeyringLookup => {
        if (options?.unavailable) return { status: "unavailable" };
        const kek = entries.get(account);
        return kek === undefined
          ? { status: "missing" }
          : { status: "found", kek: Uint8Array.from(kek) };
      }),
    set: (account, kek) =>
      Effect.sync(() => {
        if (options?.unavailable) return false;
        entries.set(account, Uint8Array.from(kek));
        return true;
      }),
  };
  return { entries, layer: Layer.succeed(SecretStoreKeyring.SecretStoreKeyring, shape) };
};

const withKeyring = <A, E, R>(
  layer: Layer.Layer<A, E, R>,
  keyring: Layer.Layer<SecretStoreKeyring.SecretStoreKeyring>,
) => layer.pipe(Layer.provideMerge(keyring));

// Makes the server-local KEK unusable (a directory in its place) so no KEK can be resolved.
const makeLocalKekUnusable = (secretsDir: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const localKekPath = path.join(path.dirname(secretsDir), "secret-store-kek");
    yield* fs.remove(localKekPath, { force: true });
    yield* fs.makeDirectory(localKekPath, { recursive: true });
  });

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
    "rejects legacy plaintext .bin instead of reading it and leaves the file untouched",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({
          prefix: "t3-secret-store-legacy-reject-",
        });
        const kek = Uint8Array.from({ length: 32 }, (_, idx) => (idx * 13 + 5) & 0xff);
        const legacyPlaintext = new TextEncoder().encode("legacy-plaintext-token");
        const replacement = new TextEncoder().encode("replacement-secret-token");

        // Seed a legacy plaintext .bin as older builds persisted it.
        let secretPath = "";
        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          secretPath = path.join(store.directory!, "legacy-oauth.bin");
          yield* fs.writeFile(secretPath, legacyPlaintext);
        }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir, kek)));

        // Neither a store with a KEK nor one without a bootstrap KEK returns the plaintext.
        for (const layer of [
          layerEncryptedServerSecretStore(baseDir, kek),
          layerEncryptedServerSecretStore(baseDir),
        ]) {
          yield* Effect.gen(function* () {
            const store = yield* ServerSecretStore.ServerSecretStore;
            const error = yield* Effect.flip(store.get("legacy-oauth"));
            assert.instanceOf(error, ServerSecretStore.SecretStoreDecodeError);
            const text = `${error.message} ${String(error.cause)}`;
            assert.notInclude(text, "legacy-plaintext-token");
            assert.notInclude(text, Buffer.from(kek).toString("base64"));

            // getOrCreateRandom must not treat the rejected file as missing and replace it.
            assert.instanceOf(
              yield* Effect.flip(store.getOrCreateRandom("legacy-oauth", 32)),
              ServerSecretStore.SecretStoreDecodeError,
            );
          }).pipe(Effect.provide(layer));
          assert.deepEqual(Uint8Array.from(yield* fs.readFile(secretPath)), legacyPlaintext);
        }

        // An explicit set with a KEK replaces the rejected file with an EXS1 envelope.
        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          yield* store.set("legacy-oauth", replacement);
          const afterSet = yield* fs.readFile(secretPath);
          assert.equal(new TextDecoder().decode(afterSet.subarray(0, 4)), "EXS1");
          assert.isFalse(Buffer.from(afterSet).includes(Buffer.from("replacement-secret-token")));
          assert.deepEqual(yield* store.get("legacy-oauth"), Option.some(replacement));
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
          tamperedCipher[tamperedCipher.byteLength - 1]! ^= 0x01;
          yield* fs.writeFile(path.join(secretsDir, "tampered-cipher.bin"), tamperedCipher);
          yield* fs.writeFile(path.join(secretsDir, "slot-a.bin"), tamperedCipher);
          const cipherErr = yield* Effect.flip(store.get("slot-a"));
          assert.instanceOf(cipherErr, ServerSecretStore.SecretStoreDecodeError);
          assert.notInclude(`${cipherErr.message} ${String(cipherErr.cause)}`, secretValue);
          assert.notInclude(`${cipherErr.message} ${String(cipherErr.cause)}`, kekBase64);

          // Tamper AuthTag byte (offset 17..32).
          const tamperedTag = Uint8Array.from(originalBytes);
          tamperedTag[20]! ^= 0xff;
          yield* fs.writeFile(path.join(secretsDir, "slot-a.bin"), tamperedTag);
          const tagErr = yield* Effect.flip(store.get("slot-a"));
          assert.instanceOf(tagErr, ServerSecretStore.SecretStoreDecodeError);

          // Restore valid envelope for wrong-KEK / missing-KEK checks.
          yield* fs.writeFile(path.join(secretsDir, "slot-a.bin"), originalBytes);
        }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir, kek)));

        // Without the shared KEK file, only the bootstrap KEK can decrypt.
        yield* fs.remove(path.join(baseDir, "userdata", "secret-store-kek"), { force: true });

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

  it.effect(
    "fails set, create, and getOrCreateRandom when no KEK is available and leaves the disk unchanged",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const plaintext = new TextEncoder().encode("must-not-be-written-in-plaintext");
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-secret-store-no-kek-" });
        yield* makeLocalKekUnusable(path.join(baseDir, "userdata", "secrets"));

        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          const directory = store.directory!;

          for (const write of [store.set, store.create]) {
            const error = yield* Effect.flip(write("no-kek-secret", plaintext));
            assert.instanceOf(error, ServerSecretStore.SecretStoreEncodeError);
            assert.notInclude(`${error.message} ${String(error.cause)}`, "must-not-be-written");
          }
          const randomError = yield* Effect.flip(store.getOrCreateRandom("no-kek-random", 32));
          assert.instanceOf(randomError, ServerSecretStore.SecretStoreEncodeError);

          assert.deepEqual(yield* fs.readDirectory(directory), []);
          assert.isFalse(yield* fs.exists(path.join(directory, "no-kek-secret.bin")));
        }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir)));
      }),
  );

  it.effect(
    "does not overwrite an existing envelope or legacy plaintext when the KEK is missing",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({
          prefix: "t3-secret-store-no-kek-keep-",
        });
        const kek = Uint8Array.from({ length: 32 }, (_, idx) => (idx * 9 + 2) & 0xff);
        const original = new TextEncoder().encode("original-encrypted-secret");
        const legacy = new TextEncoder().encode("legacy-plaintext-secret");
        const replacement = new TextEncoder().encode("replacement-secret");

        let envelopePath = "";
        let legacyPath = "";
        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          envelopePath = path.join(store.directory!, "envelope.bin");
          legacyPath = path.join(store.directory!, "legacy.bin");
          yield* store.set("envelope", original);
          yield* fs.writeFile(legacyPath, legacy);
        }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir, kek)));
        const envelopeBefore = Uint8Array.from(yield* fs.readFile(envelopePath));
        assert.equal(new TextDecoder().decode(envelopeBefore.subarray(0, 4)), "EXS1");
        const localKekPath = path.join(
          path.dirname(path.dirname(envelopePath)),
          "secret-store-kek",
        );
        const localKekBefore = Uint8Array.from(yield* fs.readFile(localKekPath));
        yield* makeLocalKekUnusable(path.dirname(envelopePath));

        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          for (const name of ["envelope", "legacy"]) {
            for (const write of [store.set, store.create]) {
              const error = yield* Effect.flip(write(name, replacement));
              assert.instanceOf(error, ServerSecretStore.SecretStoreEncodeError);
            }
          }
          // Existing ciphertext cannot be read back as plaintext either.
          assert.instanceOf(
            yield* Effect.flip(store.get("envelope")),
            ServerSecretStore.SecretStoreDecodeError,
          );
        }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir)));

        assert.deepEqual(Uint8Array.from(yield* fs.readFile(envelopePath)), envelopeBefore);
        assert.deepEqual(Uint8Array.from(yield* fs.readFile(legacyPath)), legacy);
        assert.deepEqual((yield* fs.readDirectory(path.dirname(envelopePath))).sort(), [
          "envelope.bin",
          "legacy.bin",
        ]);

        // With the local KEK restored, the untouched envelope still decrypts.
        yield* fs.remove(localKekPath, { recursive: true });
        yield* fs.writeFile(localKekPath, localKekBefore);
        yield* fs.chmod(localKekPath, 0o600);
        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          assert.deepEqual(yield* store.get("envelope"), Option.some(original));
        }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir, kek)));
      }),
  );

  it.effect(
    "encrypts writes with a persisted server-local KEK when no bootstrap KEK is configured",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-secret-store-local-kek-" });
        const plaintext = new TextEncoder().encode("cli-server-secret-value");
        const localKekPath = path.join(baseDir, "userdata", "secret-store-kek");

        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          yield* store.set("cli-secret", plaintext);
          const raw = yield* fs.readFile(path.join(store.directory!, "cli-secret.bin"));
          assert.equal(new TextDecoder().decode(raw.subarray(0, 4)), "EXS1");
          assert.isFalse(Buffer.from(raw).includes(Buffer.from("cli-server-secret-value")));
          assert.deepEqual(yield* store.get("cli-secret"), Option.some(plaintext));
        }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir)));

        const localKek = yield* fs.readFile(localKekPath);
        assert.equal(localKek.byteLength, 32);
        if ((yield* HostProcess.Platform) !== "win32") {
          assert.equal((yield* fs.stat(localKekPath)).mode & 0o777, 0o600);
        }

        // A restart reuses the same local KEK and still decrypts.
        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          assert.deepEqual(yield* store.get("cli-secret"), Option.some(plaintext));
        }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir)));
        assert.deepEqual(
          Uint8Array.from(yield* fs.readFile(localKekPath)),
          Uint8Array.from(localKek),
        );
      }),
  );

  it.effect("does not overwrite an envelope written under a different KEK", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-secret-store-other-kek-" });
      const kek = Uint8Array.from({ length: 32 }, (_, idx) => (idx * 5 + 3) & 0xff);
      const wrongKek = Uint8Array.from({ length: 32 }, (_, idx) => (idx * 7 + 1) & 0xff);
      const original = new TextEncoder().encode("original-envelope-secret");

      let envelopePath = "";
      yield* Effect.gen(function* () {
        const store = yield* ServerSecretStore.ServerSecretStore;
        envelopePath = path.join(store.directory!, "slot.bin");
        yield* store.set("slot", original);
      }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir, kek)));
      const before = Uint8Array.from(yield* fs.readFile(envelopePath));
      // Lose the shared local KEK; neither bootstrap can decrypt the migrated envelope.
      const localKekPath = path.join(baseDir, "userdata", "secret-store-kek");
      const localKekBefore = Uint8Array.from(yield* fs.readFile(localKekPath));
      yield* fs.remove(localKekPath, { force: true });

      yield* Effect.gen(function* () {
        const store = yield* ServerSecretStore.ServerSecretStore;
        const error = yield* Effect.flip(
          store.set("slot", new TextEncoder().encode("replacement")),
        );
        assert.instanceOf(error, ServerSecretStore.SecretStoreDecodeError);
      }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir, wrongKek)));
      assert.deepEqual(Uint8Array.from(yield* fs.readFile(envelopePath)), before);

      yield* fs.writeFile(localKekPath, localKekBefore);
      yield* fs.chmod(localKekPath, 0o600);
      yield* Effect.gen(function* () {
        const store = yield* ServerSecretStore.ServerSecretStore;
        assert.deepEqual(yield* store.get("slot"), Option.some(original));
      }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir, kek)));
    }),
  );

  it.effect("CLI and desktop share one keyring KEK and never write the desktop KEK to disk", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-secret-store-keyring-" });
      const keyring = makeFakeKeyring();
      const desktopKek = Uint8Array.from({ length: 32 }, (_, idx) => (idx * 17 + 9) & 0xff);
      const cliSecret = new TextEncoder().encode("cli-written-session-secret");
      const desktopSecret = new TextEncoder().encode("desktop-written-secret");
      const sharedPath = path.join(baseDir, "userdata", "secret-store-kek");
      const desktop = withKeyring(
        layerEncryptedServerSecretStore(baseDir, desktopKek),
        keyring.layer,
      );
      const cli = withKeyring(layerEncryptedServerSecretStore(baseDir), keyring.layer);

      // Desktop starts first and seeds the keyring with its protected KEK.
      yield* Effect.gen(function* () {
        const store = yield* ServerSecretStore.ServerSecretStore;
        yield* store.set("desktop-secret", desktopSecret);
      }).pipe(Effect.provide(desktop));
      assert.equal(keyring.entries.size, 1);
      assert.deepEqual(Uint8Array.from([...keyring.entries.values()][0]!), desktopKek);
      assert.isFalse(yield* fs.exists(sharedPath));

      // CLI run on the same userdata reads the keyring KEK.
      yield* Effect.gen(function* () {
        const store = yield* ServerSecretStore.ServerSecretStore;
        assert.deepEqual(yield* store.get("desktop-secret"), Option.some(desktopSecret));
        yield* store.set("server-signing-key", cliSecret);
      }).pipe(Effect.provide(cli));

      yield* Effect.gen(function* () {
        const store = yield* ServerSecretStore.ServerSecretStore;
        assert.deepEqual(yield* store.get("server-signing-key"), Option.some(cliSecret));
        assert.deepEqual(yield* store.getOrCreateRandom("server-signing-key", 32), cliSecret);
      }).pipe(Effect.provide(desktop));

      assert.isFalse(yield* fs.exists(sharedPath));
      for (const name of yield* fs.readDirectory(path.join(baseDir, "userdata"))) {
        if ((yield* fs.lstat(path.join(baseDir, "userdata", name))).type !== "File") continue;
        const bytes = yield* fs.readFile(path.join(baseDir, "userdata", name));
        assert.isFalse(Buffer.from(bytes).includes(Buffer.from(desktopKek)));
      }
    }),
  );

  it.effect(
    "a desktop or WSL bootstrap KEK replaces a different keyring entry and is never written to disk",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({
          prefix: "t3-secret-store-keyring-wsl-",
        });
        const keyring = makeFakeKeyring();
        const desktopKek = Uint8Array.from({ length: 32 }, (_, idx) => (idx * 19 + 4) & 0xff);
        const cliSecret = new TextEncoder().encode("cli-first-secret");
        const desktopSecret = new TextEncoder().encode("desktop-bootstrap-secret");
        const userdata = path.join(baseDir, "userdata");

        // The backend-side keyring (e.g. Linux inside WSL) already holds another KEK.
        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          yield* store.set("server-signing-key", cliSecret);
        }).pipe(
          Effect.provide(withKeyring(layerEncryptedServerSecretStore(baseDir), keyring.layer)),
        );
        assert.equal(keyring.entries.size, 1);
        assert.isFalse(
          Buffer.from([...keyring.entries.values()][0]!).equals(Buffer.from(desktopKek)),
        );

        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          // The bootstrap KEK is used, so the envelope under the other keyring KEK is not read.
          assert.instanceOf(
            yield* Effect.flip(store.get("server-signing-key")),
            ServerSecretStore.SecretStoreDecodeError,
          );
          yield* store.set("desktop-secret", desktopSecret);
        }).pipe(
          Effect.provide(
            withKeyring(layerEncryptedServerSecretStore(baseDir, desktopKek), keyring.layer),
          ),
        );
        assert.equal(keyring.entries.size, 1);
        assert.deepEqual(Uint8Array.from([...keyring.entries.values()][0]!), desktopKek);

        // Later runs without a bootstrap KEK use the desktop KEK from the keyring.
        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          assert.deepEqual(yield* store.get("desktop-secret"), Option.some(desktopSecret));
        }).pipe(
          Effect.provide(withKeyring(layerEncryptedServerSecretStore(baseDir), keyring.layer)),
        );

        assert.isFalse(yield* fs.exists(path.join(userdata, "secret-store-kek")));
        for (const name of yield* fs.readDirectory(userdata)) {
          const entry = path.join(userdata, name);
          if ((yield* fs.lstat(entry)).type !== "File") continue;
          assert.isFalse(Buffer.from(yield* fs.readFile(entry)).includes(Buffer.from(desktopKek)));
        }
      }),
  );

  it.effect(
    "with a keyring, a leftover plaintext local KEK file is deleted and never seeds or decrypts",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        for (const desktopFirst of [true, false]) {
          const baseDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-secret-store-keyring-leftover-",
          });
          const keyring = makeFakeKeyring();
          const desktopKek = Uint8Array.from({ length: 32 }, (_, idx) => (idx * 23 + 2) & 0xff);
          const cliSecret = new TextEncoder().encode("local-kek-cli-secret");
          const localPath = path.join(baseDir, "userdata", "secret-store-kek");

          // Earlier CLI run without a keyring created the local KEK file.
          yield* Effect.gen(function* () {
            const store = yield* ServerSecretStore.ServerSecretStore;
            yield* store.set("cli-secret", cliSecret);
          }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir)));
          const localBefore = Uint8Array.from(yield* fs.readFile(localPath));

          const bootstrap = desktopFirst ? desktopKek : undefined;
          yield* Effect.gen(function* () {
            const store = yield* ServerSecretStore.ServerSecretStore;
            // The leftover local-KEK envelope is migrated to the shared keyring KEK.
            assert.deepEqual(yield* store.get("cli-secret"), Option.some(cliSecret));
            yield* store.set("next-secret", cliSecret);
          }).pipe(
            Effect.provide(
              withKeyring(layerEncryptedServerSecretStore(baseDir, bootstrap), keyring.layer),
            ),
          );

          assert.isFalse(yield* fs.exists(localPath));
          assert.equal(keyring.entries.size, 1);
          const seeded = Uint8Array.from([...keyring.entries.values()][0]!);
          assert.isFalse(Buffer.from(seeded).equals(Buffer.from(localBefore)));
          assert.equal(Buffer.from(seeded).equals(Buffer.from(desktopKek)), desktopFirst);

          // A later CLI run with the same keyring reads the new write.
          yield* Effect.gen(function* () {
            const store = yield* ServerSecretStore.ServerSecretStore;
            assert.deepEqual(yield* store.get("next-secret"), Option.some(cliSecret));
          }).pipe(
            Effect.provide(withKeyring(layerEncryptedServerSecretStore(baseDir), keyring.layer)),
          );
          assert.isFalse(yield* fs.exists(localPath));
        }
      }),
  );

  it.effect("with a populated keyring, a leftover plaintext local KEK file is deleted", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({
        prefix: "t3-secret-store-keyring-populated-",
      });
      const keyring = makeFakeKeyring();
      const secret = new TextEncoder().encode("keyring-secret");
      const localPath = path.join(baseDir, "userdata", "secret-store-kek");
      const cli = withKeyring(layerEncryptedServerSecretStore(baseDir), keyring.layer);

      yield* Effect.gen(function* () {
        const store = yield* ServerSecretStore.ServerSecretStore;
        yield* store.set("first", secret);
      }).pipe(Effect.provide(cli));
      const storedKek = Uint8Array.from([...keyring.entries.values()][0]!);

      // A leftover file holding a different key must not be used and is removed.
      yield* fs.writeFile(
        localPath,
        Uint8Array.from({ length: 32 }, () => 7),
      );
      yield* fs.chmod(localPath, 0o600);
      yield* Effect.gen(function* () {
        const store = yield* ServerSecretStore.ServerSecretStore;
        assert.deepEqual(yield* store.get("first"), Option.some(secret));
      }).pipe(Effect.provide(cli));
      assert.isFalse(yield* fs.exists(localPath));
      assert.deepEqual(Uint8Array.from([...keyring.entries.values()][0]!), storedKek);
    }),
  );

  it.effect(
    "case 1: without a keyring, a bootstrap KEK keeps the CLI local KEK and migrates bootstrap envelopes",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({
          prefix: "t3-secret-store-boot-local-",
        });
        const desktopKek = Uint8Array.from({ length: 32 }, (_, idx) => (idx * 31 + 8) & 0xff);
        const cliSecret = new TextEncoder().encode("local-only-secret");
        const desktopSecret = new TextEncoder().encode("desktop-bootstrap-secret");
        const localPath = path.join(baseDir, "userdata", "secret-store-kek");

        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          yield* store.set("cli-secret", cliSecret);
        }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir)));
        const localBefore = Uint8Array.from(yield* fs.readFile(localPath));

        // An envelope written earlier by a desktop bootstrap KEK (kept in memory).
        const bootstrapEnvelope = yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          assert.deepEqual(yield* store.get("cli-secret"), Option.some(cliSecret));
          yield* store.set("desktop-secret", desktopSecret);
          return path.join(store.directory!, "desktop-secret.bin");
        }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir, desktopKek)));
        assert.deepEqual(Uint8Array.from(yield* fs.readFile(localPath)), localBefore);
        const migrated = Uint8Array.from(yield* fs.readFile(bootstrapEnvelope));

        // Next CLI run reads both.
        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          assert.deepEqual(yield* store.get("cli-secret"), Option.some(cliSecret));
          assert.deepEqual(yield* store.get("desktop-secret"), Option.some(desktopSecret));
        }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir)));
        // Desktop restart keeps the local file and does not rewrite an already migrated envelope.
        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          assert.deepEqual(yield* store.get("desktop-secret"), Option.some(desktopSecret));
        }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir, desktopKek)));
        assert.deepEqual(Uint8Array.from(yield* fs.readFile(bootstrapEnvelope)), migrated);
        assert.deepEqual(Uint8Array.from(yield* fs.readFile(localPath)), localBefore);
        assert.isFalse(yield* fs.exists(`${localPath}.next`));
      }),
  );

  it.effect(
    "case 2: without a keyring, a local KEK equal to the bootstrap KEK is rotated to a new local KEK",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-secret-store-rotate-" });
        const desktopKek = Uint8Array.from({ length: 32 }, (_, idx) => (idx * 37 + 3) & 0xff);
        const desktopSecret = new TextEncoder().encode("bootstrap-copy-secret");
        const userdata = path.join(baseDir, "userdata");
        const localPath = path.join(userdata, "secret-store-kek");

        let envelopePath = "";
        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          envelopePath = path.join(store.directory!, "desktop-secret.bin");
          yield* store.set("desktop-secret", desktopSecret);
        }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir, desktopKek)));
        // Simulate an older build that copied the desktop KEK into the local file, and an
        // envelope still encrypted under it.
        yield* fs.writeFile(localPath, desktopKek);
        yield* fs.chmod(localPath, 0o600);
        yield* fs.writeFile(
          envelopePath,
          yield* Effect.promise(() => envelopeUnder("desktop-secret", desktopSecret, desktopKek)),
        );

        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          assert.deepEqual(yield* store.get("desktop-secret"), Option.some(desktopSecret));
        }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir, desktopKek)));

        const rotated = Uint8Array.from(yield* fs.readFile(localPath));
        assert.equal(rotated.byteLength, 32);
        assert.isFalse(Buffer.from(rotated).equals(Buffer.from(desktopKek)));
        assert.isFalse(yield* fs.exists(`${localPath}.next`));
        if ((yield* HostProcess.Platform) !== "win32") {
          assert.equal((yield* fs.stat(localPath)).mode & 0o777, 0o600);
        }

        // CLI reads the rotated secret.
        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          assert.deepEqual(yield* store.get("desktop-secret"), Option.some(desktopSecret));
        }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir)));
      }),
  );

  it.effect(
    "case 2 is reentrant: a staged replacement KEK is resumed without losing either side",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-secret-store-resume-" });
        const desktopKek = Uint8Array.from({ length: 32 }, (_, idx) => (idx * 41 + 5) & 0xff);
        const stagedKek = Uint8Array.from({ length: 32 }, (_, idx) => (idx * 43 + 9) & 0xff);
        const oldSecret = new TextEncoder().encode("still-under-bootstrap");
        const newSecret = new TextEncoder().encode("already-under-staged");
        const userdata = path.join(baseDir, "userdata");
        const localPath = path.join(userdata, "secret-store-kek");

        // Crash state: local file still holds the bootstrap copy, the staged key exists, and
        // one envelope was already re-encrypted under the staged key.
        let oldPath = "";
        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          oldPath = path.join(store.directory!, "old.bin");
          yield* store.set("old", oldSecret);
        }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir, desktopKek)));
        yield* fs.writeFile(localPath, desktopKek);
        yield* fs.chmod(localPath, 0o600);
        yield* fs.writeFile(
          oldPath,
          yield* Effect.promise(() => envelopeUnder("old", oldSecret, desktopKek)),
        );
        const newPath = path.join(path.dirname(oldPath), "new.bin");
        yield* fs.writeFile(
          newPath,
          yield* Effect.promise(() => envelopeUnder("new", newSecret, stagedKek)),
        );
        // An envelope no key can open stays byte-for-byte unchanged.
        const foreignPath = path.join(path.dirname(oldPath), "foreign.bin");
        const foreign = yield* Effect.promise(() =>
          envelopeUnder(
            "foreign",
            oldSecret,
            Uint8Array.from({ length: 32 }, () => 99),
          ),
        );
        yield* fs.writeFile(foreignPath, foreign);
        yield* fs.writeFile(`${localPath}.next`, stagedKek);
        yield* fs.chmod(`${localPath}.next`, 0o600);

        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          assert.deepEqual(yield* store.get("old"), Option.some(oldSecret));
          assert.deepEqual(yield* store.get("new"), Option.some(newSecret));
        }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir, desktopKek)));
        assert.deepEqual(Uint8Array.from(yield* fs.readFile(localPath)), stagedKek);
        assert.isFalse(yield* fs.exists(`${localPath}.next`));
        assert.deepEqual(Uint8Array.from(yield* fs.readFile(foreignPath)), foreign);

        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          assert.deepEqual(yield* store.get("old"), Option.some(oldSecret));
          assert.deepEqual(yield* store.get("new"), Option.some(newSecret));
        }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir)));
      }),
  );

  it.effect(
    "without a keyring, a desktop or WSL bootstrap KEK stays in memory and is never written to disk",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-secret-store-wsl-" });
        const desktopKek = Uint8Array.from({ length: 32 }, (_, idx) => (idx * 29 + 6) & 0xff);
        const secret = new TextEncoder().encode("wsl-bootstrap-secret");
        const userdata = path.join(baseDir, "userdata");

        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          yield* store.set("server-signing-key", secret);
          assert.deepEqual(yield* store.get("server-signing-key"), Option.some(secret));
        }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir, desktopKek)));

        const localPath = path.join(userdata, "secret-store-kek");
        assert.isTrue(yield* fs.exists(localPath));
        assert.isFalse(Buffer.from(yield* fs.readFile(localPath)).equals(Buffer.from(desktopKek)));
        for (const name of yield* fs.readDirectory(userdata)) {
          if ((yield* fs.lstat(path.join(baseDir, "userdata", name))).type !== "File") continue;
          const bytes = yield* fs.readFile(path.join(userdata, name));
          assert.isFalse(Buffer.from(bytes).equals(Buffer.from(desktopKek)));
        }
        // A later CLI run reads what the desktop wrote.
        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          assert.deepEqual(yield* store.get("server-signing-key"), Option.some(secret));
        }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir)));
        const raw = yield* fs.readFile(path.join(userdata, "secrets", "server-signing-key.bin"));
        assert.equal(new TextDecoder().decode(raw.subarray(0, 4)), "EXS1");

        // Restart with the same bootstrap still reads it.
        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          assert.deepEqual(yield* store.get("server-signing-key"), Option.some(secret));
        }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir, desktopKek)));
      }),
  );

  it.effect("rejects a symlinked or non-0600 local KEK file", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const plaintext = new TextEncoder().encode("must-not-use-untrusted-kek");

      for (const variant of ["symlink", "mode"] as const) {
        if (variant === "mode" && (yield* HostProcess.Platform) === "win32") continue;
        const baseDir = yield* fs.makeTempDirectoryScoped({
          prefix: `t3-secret-store-${variant}-`,
        });
        const localPath = path.join(baseDir, "userdata", "secret-store-kek");
        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          yield* store.set("seed", plaintext);
        }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir)));

        if (variant === "symlink") {
          const realPath = path.join(baseDir, "userdata", "elsewhere-kek");
          yield* fs.rename(localPath, realPath);
          yield* fs.symlink(realPath, localPath);
        } else {
          yield* fs.chmod(localPath, 0o644);
        }

        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          assert.instanceOf(
            yield* Effect.flip(store.get("seed")),
            ServerSecretStore.SecretStoreDecodeError,
          );
          assert.instanceOf(
            yield* Effect.flip(store.set("new", plaintext)),
            ServerSecretStore.SecretStoreEncodeError,
          );
          assert.isFalse(yield* fs.exists(path.join(store.directory!, "new.bin")));
        }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir)));
      }
    }),
  );
  it.effect("with a keyring, the staged KEK file is deleted only after its envelopes migrate", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      for (const failMigration of [false, true]) {
        const baseDir = yield* fs.makeTempDirectoryScoped({
          prefix: "t3-secret-store-keyring-staged-",
        });
        const keyring = makeFakeKeyring();
        const stagedKek = Uint8Array.from({ length: 32 }, (_, idx) => (idx * 47 + 1) & 0xff);
        const stagedSecret = new TextEncoder().encode("staged-key-secret");
        const userdata = path.join(baseDir, "userdata");
        const localPath = path.join(userdata, "secret-store-kek");
        const cli = withKeyring(layerEncryptedServerSecretStore(baseDir), keyring.layer);

        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          yield* store.set("seed", stagedSecret);
        }).pipe(Effect.provide(cli));
        // Crash state from an interrupted local-KEK rotation: a local file and a staged KEK.
        yield* fs.writeFile(localPath, stagedKek);
        yield* fs.chmod(localPath, 0o600);
        yield* fs.writeFile(`${localPath}.next`, stagedKek);
        yield* fs.chmod(`${localPath}.next`, 0o600);
        const stagedPath = path.join(userdata, "secrets", "staged.bin");
        const stagedEnvelope = yield* Effect.promise(() =>
          envelopeUnder("staged", stagedSecret, stagedKek),
        );
        yield* fs.writeFile(stagedPath, stagedEnvelope);

        if (failMigration) {
          yield* Effect.gen(function* () {
            const store = yield* ServerSecretStore.ServerSecretStore;
            yield* store.get("seed");
          }).pipe(Effect.provide(cli.pipe(Layer.provideMerge(layerBinRenameFailureFileSystem))));
          assert.isTrue(yield* fs.exists(`${localPath}.next`));
          assert.deepEqual(Uint8Array.from(yield* fs.readFile(stagedPath)), stagedEnvelope);
        } else {
          yield* Effect.gen(function* () {
            const store = yield* ServerSecretStore.ServerSecretStore;
            assert.deepEqual(yield* store.get("staged"), Option.some(stagedSecret));
          }).pipe(Effect.provide(cli));
          assert.isFalse(yield* fs.exists(`${localPath}.next`));
        }
      }
    }),
  );

  it.effect(
    "case 1: the staged KEK file is deleted only after its envelopes move to the kept local KEK",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        for (const failMigration of [false, true]) {
          const baseDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-secret-store-case1-staged-",
          });
          const desktopKek = Uint8Array.from({ length: 32 }, (_, idx) => (idx * 53 + 7) & 0xff);
          const stagedKek = Uint8Array.from({ length: 32 }, (_, idx) => (idx * 59 + 2) & 0xff);
          const cliSecret = new TextEncoder().encode("cli-local-secret");
          const stagedSecret = new TextEncoder().encode("staged-key-secret");
          const userdata = path.join(baseDir, "userdata");
          const localPath = path.join(userdata, "secret-store-kek");

          yield* Effect.gen(function* () {
            const store = yield* ServerSecretStore.ServerSecretStore;
            yield* store.set("cli-secret", cliSecret);
          }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir)));
          const localBefore = Uint8Array.from(yield* fs.readFile(localPath));
          yield* fs.writeFile(`${localPath}.next`, stagedKek);
          yield* fs.chmod(`${localPath}.next`, 0o600);
          const stagedPath = path.join(userdata, "secrets", "staged.bin");
          const stagedEnvelope = yield* Effect.promise(() =>
            envelopeUnder("staged", stagedSecret, stagedKek),
          );
          yield* fs.writeFile(stagedPath, stagedEnvelope);

          const desktop = layerEncryptedServerSecretStore(baseDir, desktopKek);
          if (failMigration) {
            yield* Effect.gen(function* () {
              const store = yield* ServerSecretStore.ServerSecretStore;
              yield* store.get("cli-secret");
            }).pipe(
              Effect.provide(desktop.pipe(Layer.provideMerge(layerBinRenameFailureFileSystem))),
            );
            assert.isTrue(yield* fs.exists(`${localPath}.next`));
            assert.deepEqual(Uint8Array.from(yield* fs.readFile(stagedPath)), stagedEnvelope);
          } else {
            yield* Effect.gen(function* () {
              const store = yield* ServerSecretStore.ServerSecretStore;
              assert.deepEqual(yield* store.get("staged"), Option.some(stagedSecret));
              assert.deepEqual(yield* store.get("cli-secret"), Option.some(cliSecret));
            }).pipe(Effect.provide(desktop));
            assert.isFalse(yield* fs.exists(`${localPath}.next`));
            // A later CLI run reads the migrated envelope.
            yield* Effect.gen(function* () {
              const store = yield* ServerSecretStore.ServerSecretStore;
              assert.deepEqual(yield* store.get("staged"), Option.some(stagedSecret));
            }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir)));
          }
          assert.deepEqual(Uint8Array.from(yield* fs.readFile(localPath)), localBefore);
        }
      }),
  );
  it.effect(
    "without a keyring or bootstrap, a CLI finishes an interrupted case 2 rotation from the staged KEK",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        for (const failMigration of [false, true]) {
          const baseDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-secret-store-cli-resume-",
          });
          const desktopKek = Uint8Array.from({ length: 32 }, (_, idx) => (idx * 61 + 3) & 0xff);
          const stagedKek = Uint8Array.from({ length: 32 }, (_, idx) => (idx * 67 + 11) & 0xff);
          const oldSecret = new TextEncoder().encode("still-under-desktop-copy");
          const newSecret = new TextEncoder().encode("already-under-staged");
          const userdata = path.join(baseDir, "userdata");
          const localPath = path.join(userdata, "secret-store-kek");
          const nextPath = localPath + ".next";
          const secretsDir = path.join(userdata, "secrets");

          // Crash state of case 2: local file still holds the desktop KEK copy, the staged
          // replacement exists, and one envelope already moved to the staged KEK.
          let oldPath = "";
          yield* Effect.gen(function* () {
            const store = yield* ServerSecretStore.ServerSecretStore;
            oldPath = path.join(store.directory!, "old.bin");
            yield* store.set("old", oldSecret);
          }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir, desktopKek)));
          yield* fs.writeFile(localPath, desktopKek);
          yield* fs.chmod(localPath, 0o600);
          const oldEnvelope = yield* Effect.promise(() =>
            envelopeUnder("old", oldSecret, desktopKek),
          );
          yield* fs.writeFile(oldPath, oldEnvelope);
          const newPath = path.join(secretsDir, "new.bin");
          const newEnvelope = yield* Effect.promise(() =>
            envelopeUnder("new", newSecret, stagedKek),
          );
          yield* fs.writeFile(newPath, newEnvelope);
          yield* fs.writeFile(nextPath, stagedKek);
          yield* fs.chmod(nextPath, 0o600);

          const cli = layerEncryptedServerSecretStore(baseDir);
          if (failMigration) {
            yield* Effect.gen(function* () {
              const store = yield* ServerSecretStore.ServerSecretStore;
              // The staged KEK is in use; nothing is moved back onto the desktop copy.
              assert.deepEqual(yield* store.get("new"), Option.some(newSecret));
            }).pipe(Effect.provide(cli.pipe(Layer.provideMerge(layerBinRenameFailureFileSystem))));
            assert.deepEqual(Uint8Array.from(yield* fs.readFile(localPath)), desktopKek);
            assert.isTrue(yield* fs.exists(nextPath));
            assert.deepEqual(Uint8Array.from(yield* fs.readFile(oldPath)), oldEnvelope);
            assert.deepEqual(Uint8Array.from(yield* fs.readFile(newPath)), newEnvelope);
          } else {
            yield* Effect.gen(function* () {
              const store = yield* ServerSecretStore.ServerSecretStore;
              assert.deepEqual(yield* store.get("old"), Option.some(oldSecret));
              assert.deepEqual(yield* store.get("new"), Option.some(newSecret));
            }).pipe(Effect.provide(cli));
            assert.deepEqual(Uint8Array.from(yield* fs.readFile(localPath)), stagedKek);
            assert.isFalse(yield* fs.exists(nextPath));

            // A later CLI run and a later desktop run both read both secrets.
            for (const layer of [cli, layerEncryptedServerSecretStore(baseDir, desktopKek)]) {
              yield* Effect.gen(function* () {
                const store = yield* ServerSecretStore.ServerSecretStore;
                assert.deepEqual(yield* store.get("old"), Option.some(oldSecret));
                assert.deepEqual(yield* store.get("new"), Option.some(newSecret));
              }).pipe(Effect.provide(layer));
            }
            assert.deepEqual(Uint8Array.from(yield* fs.readFile(localPath)), stagedKek);
          }
        }
      }),
  );

  it.effect(
    "without a keyring or bootstrap, a staged KEK equal to the local file is not a rotation key",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-secret-store-cli-same-" });
        const cliSecret = new TextEncoder().encode("cli-local-secret");
        const localPath = path.join(baseDir, "userdata", "secret-store-kek");

        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          yield* store.set("cli-secret", cliSecret);
        }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir)));
        const localBefore = Uint8Array.from(yield* fs.readFile(localPath));
        const nextPath = localPath + ".next";
        yield* fs.writeFile(nextPath, localBefore);
        yield* fs.chmod(nextPath, 0o600);

        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          assert.deepEqual(yield* store.get("cli-secret"), Option.some(cliSecret));
        }).pipe(Effect.provide(layerEncryptedServerSecretStore(baseDir)));
        assert.deepEqual(Uint8Array.from(yield* fs.readFile(localPath)), localBefore);
      }),
  );
});

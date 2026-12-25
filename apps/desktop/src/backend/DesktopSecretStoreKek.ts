import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as PlatformError from "effect/PlatformError";
import * as Option from "effect/Option";
import * as SynchronizedRef from "effect/SynchronizedRef";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";

const SECRET_STORE_KEK_FILE_NAME = "secret-kek.enc";
const SECRET_STORE_KEK_BYTES = 32;
const SECRET_STORE_KEK_BASE64_PATTERN = /^[A-Za-z0-9+/]{43}=$/;

const isValidKekBase64 = (value: string): boolean =>
  SECRET_STORE_KEK_BASE64_PATTERN.test(value) &&
  Buffer.from(value, "base64").byteLength === SECRET_STORE_KEK_BYTES;

const readExistingKek = Effect.fn("desktop.secretStoreKek.readExisting")(function* (
  kekPath: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const safeStorage = yield* ElectronSafeStorage.ElectronSafeStorage;

  const encrypted = yield* fileSystem.readFile(kekPath).pipe(
    Effect.asSome,
    Effect.catch((cause) =>
      cause.reason._tag === "NotFound"
        ? Effect.succeedNone
        : Effect.logWarning("Failed to read persisted backend secret store key.", {
            component: "desktop-secret-store-kek",
            kekPath,
          }).pipe(Effect.as(Option.none())),
    ),
  );
  if (Option.isNone(encrypted)) {
    return { status: "missing" } as const;
  }

  const decrypted = yield* safeStorage.decryptString(encrypted.value).pipe(
    Effect.asSome,
    Effect.catch(() =>
      Effect.logWarning(
        "Failed to decrypt persisted backend secret store key; keeping existing file untouched.",
        {
          component: "desktop-secret-store-kek",
          kekPath,
        },
      ).pipe(Effect.as(Option.none())),
    ),
  );
  if (Option.isNone(decrypted)) {
    return { status: "unreadable" } as const;
  }

  const trimmed = decrypted.value.trim();
  if (!isValidKekBase64(trimmed)) {
    yield* Effect.logWarning(
      "Persisted backend secret store key has an invalid format; keeping existing file untouched.",
      {
        component: "desktop-secret-store-kek",
        kekPath,
      },
    );
    return { status: "unreadable" } as const;
  }

  return { status: "ok", kek: trimmed } as const;
});

const persistNewKek = Effect.fn("desktop.secretStoreKek.persistNew")(function* (
  kekPath: string,
  encrypted: Uint8Array,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const random = yield* SecureRandom.SecureRandom;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;

  yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true });
  yield* fileSystem.chmod(environment.stateDir, 0o700).pipe(Effect.ignore);

  const uuid = yield* random.uuidV4();
  const tempPath = `${kekPath}.${uuid}.tmp`;
  return yield* Effect.gen(function* () {
    yield* Effect.scoped(
      Effect.gen(function* () {
        const file = yield* fileSystem.open(tempPath, { flag: "wx", mode: 0o600 });
        yield* file.writeAll(encrypted);
        yield* file.sync;
      }),
    );
    yield* fileSystem.chmod(tempPath, 0o600);
    yield* fileSystem.link(tempPath, kekPath);
    yield* fileSystem.chmod(kekPath, 0o600).pipe(Effect.ignore);
    return "created" as const;
  }).pipe(
    Effect.catch((cause) =>
      cause.reason._tag === "AlreadyExists"
        ? Effect.succeed("exists" as const)
        : Effect.logWarning("Failed to persist backend secret store key.", {
            component: "desktop-secret-store-kek",
            kekPath,
          }).pipe(Effect.as("failed" as const)),
    ),
    Effect.ensuring(fileSystem.remove(tempPath).pipe(Effect.ignore)),
  );
});

type SecretStoreKekUnavailableReason =
  | "os-encryption-unavailable"
  | "persisted-key-unreadable"
  | "key-encryption-failed"
  | "key-persistence-failed";

/**
 * Fail-closed error for a desktop KEK that exists but cannot be used. The message names only
 * the reason, never key material.
 */
const secretStoreKekUnavailable = (reason: SecretStoreKekUnavailableReason) =>
  PlatformError.systemError({
    _tag: "Unknown",
    module: "DesktopSecretStoreKek",
    method: "readOrCreateSecretStoreKek",
    description: `Backend secret store encryption key is unavailable (${reason}); refusing to start the backend without encrypted secret storage.`,
  });

/**
 * Resolves or lazily generates the 32-byte backend ServerSecretStore KEK protected by
 * ElectronSafeStorage. Returns none when OS-backed encryption is unavailable (e.g. Linux
 * without a keyring or headless environments), so the server falls back to its encrypted
 * local KEK. Fails when an existing key file cannot be decrypted (never overwriting it).
 */
const readOrCreateSecretStoreKek: Effect.Effect<
  Option.Option<string>,
  PlatformError.PlatformError,
  | DesktopEnvironment.DesktopEnvironment
  | ElectronSafeStorage.ElectronSafeStorage
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
> = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const safeStorage = yield* ElectronSafeStorage.ElectronSafeStorage;
  const random = yield* SecureRandom.SecureRandom;
  const kekPath = environment.path.join(environment.stateDir, SECRET_STORE_KEK_FILE_NAME);

  const available = yield* safeStorage.isEncryptionAvailable.pipe(
    Effect.orElseSucceed(() => false),
  );
  if (!available) {
    // No OS-backed KEK (e.g. Linux without a keyring). Start the backend without a bootstrap
    // KEK; the server then encrypts with its own 0600 local KEK, never in plaintext.
    yield* Effect.logWarning(
      "Electron safe storage encryption is unavailable; backend secret store will use the server-local KEK.",
      {
        component: "desktop-secret-store-kek",
      },
    );
    return Option.none<string>();
  }

  const existing = yield* readExistingKek(kekPath);
  if (existing.status === "ok") {
    return Option.some(existing.kek);
  }
  if (existing.status === "unreadable") {
    return yield* secretStoreKekUnavailable("persisted-key-unreadable");
  }

  const generatedBytes = yield* random.randomBytes(SECRET_STORE_KEK_BYTES);
  const generatedBase64 = Buffer.from(generatedBytes).toString("base64");
  const encrypted = yield* safeStorage.encryptString(generatedBase64).pipe(
    Effect.asSome,
    Effect.catch(() =>
      Effect.logWarning("Failed to encrypt newly generated backend secret store key.", {
        component: "desktop-secret-store-kek",
      }).pipe(Effect.as(Option.none())),
    ),
  );
  if (Option.isNone(encrypted)) {
    return yield* secretStoreKekUnavailable("key-encryption-failed");
  }

  const persisted = yield* persistNewKek(kekPath, encrypted.value);
  if (persisted === "created") {
    return Option.some(generatedBase64);
  }
  if (persisted === "exists") {
    const raced = yield* readExistingKek(kekPath);
    return raced.status === "ok"
      ? Option.some(raced.kek)
      : yield* secretStoreKekUnavailable("persisted-key-unreadable");
  }
  return yield* secretStoreKekUnavailable("key-persistence-failed");
}).pipe(Effect.withSpan("desktop.secretStoreKek.readOrCreate"));

/**
 * Creates a lazily resolved, memoized accessor for the backend secret store KEK.
 * The resolved value (including none) is cached so concurrent backends share one decision;
 * failures are not cached.
 */
export const makeSecretStoreBootstrap = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const safeStorage = yield* ElectronSafeStorage.ElectronSafeStorage;
  const fileSystem = yield* FileSystem.FileSystem;
  const random = yield* SecureRandom.SecureRandom;
  const ref = yield* SynchronizedRef.make(Option.none<Option.Option<string>>());
  const cached = SynchronizedRef.modifyEffect(ref, (current) =>
    Option.match(current, {
      onSome: (cached) => Effect.succeed([cached, current] as const),
      onNone: () =>
        readOrCreateSecretStoreKek.pipe(
          Effect.provideService(DesktopEnvironment.DesktopEnvironment, environment),
          Effect.provideService(ElectronSafeStorage.ElectronSafeStorage, safeStorage),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(SecureRandom.SecureRandom, random),
          Effect.map((kek) => [kek, Option.some(kek)] as const),
        ),
    }),
  );
  // Only supply bootstrap material. ServerSecretStore owns persisted keys and migration.
  return cached.pipe(
    Effect.map((kek): { readonly secretStoreKek?: string } =>
      Option.isSome(kek) ? { secretStoreKek: kek.value } : {},
    ),
  );
});

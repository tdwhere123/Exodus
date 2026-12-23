import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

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

/**
 * Resolves or lazily generates the 32-byte backend ServerSecretStore KEK protected by
 * ElectronSafeStorage. Returns Option.none() when OS-backed encryption is unavailable
 * (e.g. Linux without a keyring or headless environments) or when an existing key file
 * cannot be decrypted (never overwriting it).
 */
export const readOrCreateSecretStoreKek = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const safeStorage = yield* ElectronSafeStorage.ElectronSafeStorage;
  const random = yield* SecureRandom.SecureRandom;
  const kekPath = environment.path.join(environment.stateDir, SECRET_STORE_KEK_FILE_NAME);

  const available = yield* safeStorage.isEncryptionAvailable.pipe(
    Effect.catch(() => Effect.succeed(false)),
  );
  if (!available) {
    yield* Effect.logWarning(
      "Electron safe storage encryption is unavailable; backend secret store will run without desktop KEK encryption.",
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
    return Option.none<string>();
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
    return Option.none<string>();
  }

  const persisted = yield* persistNewKek(kekPath, encrypted.value);
  if (persisted === "created") {
    return Option.some(generatedBase64);
  }
  if (persisted === "exists") {
    const raced = yield* readExistingKek(kekPath);
    return raced.status === "ok" ? Option.some(raced.kek) : Option.none<string>();
  }
  return Option.none<string>();
}).pipe(Effect.withSpan("desktop.secretStoreKek.readOrCreate"));

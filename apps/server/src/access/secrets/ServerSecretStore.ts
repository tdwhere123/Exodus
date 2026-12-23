// @effect-diagnostics nodeBuiltinImport:off - AES-256-GCM envelope encryption uses Node's crypto module.
import * as NodeCrypto from "node:crypto";

import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Semaphore from "effect/Semaphore";

import * as HostProcess from "@exodus/shared/HostProcess";

import * as ServerConfig from "../../platform/config/ServerConfig.ts";
import * as SecretStoreKeyring from "./SecretStoreKeyring.ts";
import {
  SecretStoreConcurrentReadError,
  SecretStoreDecodeError,
  SecretStoreEncodeError,
  SecretStoreError,
  SecretStoreNameError,
  SecretStorePersistError,
  SecretStoreRandomGenerationError,
  SecretStoreReadError,
  SecretStoreRemoveError,
  SecretStoreSecureError,
  SecretStoreTemporaryPathError,
  ServerSecretStore,
  isSecretAlreadyExistsError,
  isSecretStoreError,
} from "../../platform/secrets/ServerSecretStoreTag.ts";

export {
  SecretStoreConcurrentReadError,
  SecretStoreDecodeError,
  SecretStoreEncodeError,
  SecretStoreError,
  SecretStoreNameError,
  SecretStorePersistError,
  SecretStoreRandomGenerationError,
  SecretStoreReadError,
  SecretStoreRemoveError,
  SecretStoreSecureError,
  SecretStoreTemporaryPathError,
  ServerSecretStore,
  isSecretAlreadyExistsError,
  isSecretStoreError,
};

const ENVELOPE_MAGIC = Uint8Array.from([0x45, 0x58, 0x53, 0x31]); // "EXS1"
const ENVELOPE_VERSION = 0x01;
const ENVELOPE_IV_BYTES = 12;
const ENVELOPE_TAG_BYTES = 16;
const ENVELOPE_HEADER_BYTES =
  ENVELOPE_MAGIC.byteLength + 1 + ENVELOPE_IV_BYTES + ENVELOPE_TAG_BYTES;
const SECRET_STORE_KEK_BYTES = 32;
const LOCAL_KEK_FILE_NAME = "secret-store-kek";

type LocalKekState =
  | { readonly status: "ok"; readonly kek: Uint8Array }
  | { readonly status: "missing" }
  | { readonly status: "unusable" };

const hasEnvelopeMagic = (bytes: Uint8Array): boolean =>
  bytes.byteLength >= ENVELOPE_MAGIC.byteLength &&
  bytes[0] === ENVELOPE_MAGIC[0] &&
  bytes[1] === ENVELOPE_MAGIC[1] &&
  bytes[2] === ENVELOPE_MAGIC[2] &&
  bytes[3] === ENVELOPE_MAGIC[3];

const secretEnvelopeAad = (name: string): Buffer => Buffer.from(`exodus:secret:v1:${name}`, "utf8");

/** Returns the plaintext, or undefined when the envelope is malformed or fails authentication. */
const decryptEnvelope = (
  name: string,
  stored: Uint8Array,
  key: Uint8Array,
): Uint8Array | undefined => {
  if (
    stored.byteLength < ENVELOPE_HEADER_BYTES ||
    stored[ENVELOPE_MAGIC.byteLength] !== ENVELOPE_VERSION
  ) {
    return undefined;
  }
  const ivStart = ENVELOPE_MAGIC.byteLength + 1;
  const tagStart = ivStart + ENVELOPE_IV_BYTES;
  try {
    const decipher = NodeCrypto.createDecipheriv(
      "aes-256-gcm",
      key,
      stored.subarray(ivStart, tagStart),
      {
        authTagLength: ENVELOPE_TAG_BYTES,
      },
    );
    decipher.setAAD(secretEnvelopeAad(name));
    decipher.setAuthTag(stored.subarray(tagStart, ENVELOPE_HEADER_BYTES));
    const plaintext = Buffer.concat([
      decipher.update(stored.subarray(ENVELOPE_HEADER_BYTES)),
      decipher.final(),
    ]);
    return Uint8Array.from(plaintext);
  } catch {
    return undefined;
  }
};

/** @public */
export const make = Effect.gen(function* () {
  const crypto = yield* SecureRandom.SecureRandom;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const serverConfig = yield* ServerConfig.ServerConfig;

  const configuredKek = serverConfig.secretStoreKek
    ? Redacted.value(serverConfig.secretStoreKek)
    : undefined;
  if (configuredKek !== undefined && configuredKek.byteLength !== SECRET_STORE_KEK_BYTES) {
    return yield* new SecretStoreSecureError({
      resource: "secret store encryption key",
      cause: new Error(`Expected a ${SECRET_STORE_KEK_BYTES}-byte encryption key.`),
    });
  }
  let kek = configuredKek !== undefined ? Uint8Array.from(configuredKek) : undefined;

  yield* fileSystem.makeDirectory(serverConfig.secretsDir, { recursive: true });
  yield* fileSystem.chmod(serverConfig.secretsDir, 0o700).pipe(
    Effect.mapError(
      (cause) =>
        new SecretStoreSecureError({
          resource: `secrets directory ${serverConfig.secretsDir}`,
          cause,
        }),
    ),
  );

  // CLI and desktop share userdata/secrets, so they share one KEK. With an OS keyring the
  // KEK lives there, keyed by the userdata directory. Only without a keyring may a locally
  // generated 0600 file beside secrets be used. A desktop bootstrap KEK is never written to
  // disk; it is kept in the keyring or used in memory, and stays a read fallback.
  const localKekPath = path.join(path.dirname(serverConfig.secretsDir), LOCAL_KEK_FILE_NAME);
  const keyringAccount = path.dirname(serverConfig.secretsDir);
  const bootstrapKek = kek;
  const readFallbackKeks: Array<Uint8Array> = [];
  const injectedKeyring = yield* Effect.serviceOption(SecretStoreKeyring.SecretStoreKeyring);
  const keyring = Option.getOrElse(
    injectedKeyring,
    () => SecretStoreKeyring.defaultSecretStoreKeyring,
  );
  const checkFilePermissions = (yield* HostProcess.Platform) !== "win32";

  // Accepts only a regular (non-symlink) 0600 file holding exactly one KEK.
  const readLocalKek: Effect.Effect<LocalKekState> = Effect.gen(function* () {
    const info = yield* fileSystem.lstat(localKekPath).pipe(
      Effect.catchIf(
        (cause) => cause.reason._tag === "NotFound",
        () => Effect.undefined,
      ),
    );
    if (info === undefined) {
      return { status: "missing" } as const;
    }
    if (info.type !== "File") return { status: "unusable" } as const;
    if (checkFilePermissions && (info.mode & 0o777) !== 0o600) {
      return { status: "unusable" } as const;
    }
    const bytes = yield* fileSystem.readFile(localKekPath);
    return bytes.byteLength === SECRET_STORE_KEK_BYTES
      ? ({ status: "ok", kek: new Uint8Array(bytes) } as const)
      : ({ status: "unusable" } as const);
  }).pipe(Effect.orElseSucceed((): LocalKekState => ({ status: "unusable" })));

  const secretsContainEnvelope = Effect.gen(function* () {
    const entries = yield* fileSystem.readDirectory(serverConfig.secretsDir);
    for (const entry of entries) {
      if (!entry.endsWith(".bin")) continue;
      const bytes = yield* fileSystem
        .readFile(path.join(serverConfig.secretsDir, entry))
        .pipe(Effect.orElseSucceed(() => new Uint8Array()));
      if (hasEnvelopeMagic(bytes)) return true;
    }
    return false;
  }).pipe(Effect.orElseSucceed(() => true));

  const persistLocalKek = (bytes: Uint8Array) =>
    crypto.uuidV4().pipe(
      Effect.flatMap((uuid) => {
        const tempPath = `${localKekPath}.${uuid}.tmp`;
        return Effect.gen(function* () {
          yield* Effect.scoped(
            Effect.gen(function* () {
              const file = yield* fileSystem.open(tempPath, { flag: "wx", mode: 0o600 });
              yield* file.writeAll(bytes);
              yield* file.sync;
            }),
          );
          yield* fileSystem.chmod(tempPath, 0o600);
          yield* fileSystem.link(tempPath, localKekPath);
          yield* fileSystem.chmod(localKekPath, 0o600).pipe(Effect.ignore);
          return true;
        }).pipe(
          Effect.ensuring(fileSystem.remove(tempPath).pipe(Effect.ignore)),
          Effect.orElseSucceed(() => false),
        );
      }),
      Effect.orElseSucceed(() => false),
    );

  // Generates and persists a local KEK, or adopts whatever another process persisted.
  const createLocalKek = Effect.gen(function* () {
    const generated = yield* crypto
      .randomBytes(SECRET_STORE_KEK_BYTES)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (generated === undefined) return undefined;
    if (yield* persistLocalKek(generated)) return new Uint8Array(generated);
    const raced = yield* readLocalKek;
    return raced.status === "ok" ? new Uint8Array(raced.kek) : undefined;
  });

  // Stores `candidate` in the keyring, or adopts whatever another process stored.
  const storeInKeyring = Effect.fn("storeInKeyring")(function* (candidate: Uint8Array) {
    if (yield* keyring.set(keyringAccount, candidate)) return new Uint8Array(candidate);
    const raced = yield* keyring.get(keyringAccount);
    return raced.status === "found" && raced.kek.byteLength === SECRET_STORE_KEK_BYTES
      ? new Uint8Array(raced.kek)
      : undefined;
  });

  const addFallback = (candidate: Uint8Array | undefined) => {
    if (candidate !== undefined && kek !== undefined && candidate !== kek) {
      readFallbackKeks.push(new Uint8Array(candidate));
    }
  };

  {
    const local = yield* readLocalKek;
    const localKek = local.status === "ok" ? new Uint8Array(local.kek) : undefined;
    const stored = yield* keyring.get(keyringAccount);
    if (stored.status === "found" && stored.kek.byteLength === SECRET_STORE_KEK_BYTES) {
      kek = new Uint8Array(stored.kek);
    } else if (stored.status !== "unavailable") {
      // Keyring usable but empty: seed it with the desktop KEK, else the existing local KEK,
      // else a fresh KEK. Nothing is written to disk.
      const candidate =
        bootstrapKek ??
        localKek ??
        ((yield* secretsContainEnvelope)
          ? undefined
          : yield* crypto
              .randomBytes(SECRET_STORE_KEK_BYTES)
              .pipe(Effect.orElseSucceed(() => undefined)));
      if (candidate !== undefined) {
        kek = (yield* storeInKeyring(candidate)) ?? bootstrapKek;
      } else {
        kek = undefined;
      }
    } else if (bootstrapKek !== undefined) {
      // No keyring: keep the protected desktop KEK in memory only.
      kek = bootstrapKek;
    } else if (localKek !== undefined) {
      kek = localKek;
    } else if (local.status === "missing" && !(yield* secretsContainEnvelope)) {
      kek = yield* createLocalKek;
    } else {
      kek = undefined;
    }
    if (bootstrapKek !== kek) addFallback(bootstrapKek);
    if (localKek !== kek) addFallback(localKek);
  }

  // Some names carry text from outside the server; one with a separator would leave the directory.
  const resolveSecretPath = (name: string): Effect.Effect<string, SecretStoreNameError> =>
    /[/\\\0]/.test(name)
      ? Effect.fail(new SecretStoreNameError({ resource: `secret ${JSON.stringify(name)}` }))
      : Effect.succeed(path.join(serverConfig.secretsDir, `${name}.bin`));
  const emptySecretRepair = yield* Semaphore.make(1);
  const isMissingOrNonEmpty = (secret: Option.Option<Uint8Array>) =>
    Option.isNone(secret) || secret.value.byteLength > 0;

  const encryptSecret = (
    name: string,
    plaintext: Uint8Array,
  ): Effect.Effect<Uint8Array, SecretStoreEncodeError> => {
    if (kek === undefined) {
      // Fail closed: never persist a secret in plaintext, and never replace an existing
      // envelope with plaintext, when no KEK is available.
      return Effect.fail(
        new SecretStoreEncodeError({
          resource: `secret ${name}`,
          cause: new Error(
            "Secret store encryption key is unavailable; refusing to write an unencrypted secret.",
          ),
        }),
      );
    }
    return crypto.randomBytes(ENVELOPE_IV_BYTES).pipe(
      Effect.mapError(
        () =>
          new SecretStoreEncodeError({
            resource: `secret ${name}`,
            cause: new Error("Failed to generate random IV for secret envelope."),
          }),
      ),
      Effect.flatMap((iv) =>
        Effect.try({
          try: () => {
            const cipher = NodeCrypto.createCipheriv("aes-256-gcm", new Uint8Array(kek), iv, {
              authTagLength: ENVELOPE_TAG_BYTES,
            });
            cipher.setAAD(secretEnvelopeAad(name));
            const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
            const authTag = cipher.getAuthTag();
            const envelope = new Uint8Array(ENVELOPE_HEADER_BYTES + ciphertext.byteLength);
            envelope.set(ENVELOPE_MAGIC, 0);
            envelope[ENVELOPE_MAGIC.byteLength] = ENVELOPE_VERSION;
            envelope.set(iv, ENVELOPE_MAGIC.byteLength + 1);
            envelope.set(authTag, ENVELOPE_MAGIC.byteLength + 1 + ENVELOPE_IV_BYTES);
            envelope.set(ciphertext, ENVELOPE_HEADER_BYTES);
            return envelope;
          },
          catch: () =>
            new SecretStoreEncodeError({
              resource: `secret ${name}`,
              cause: new Error("AES-256-GCM encryption failed."),
            }),
        }),
      ),
    );
  };

  const decryptSecret = (
    name: string,
    stored: Uint8Array,
  ): Effect.Effect<Uint8Array, SecretStoreDecodeError> => {
    if (!hasEnvelopeMagic(stored)) {
      // No legacy plaintext compatibility: anything that is not an EXS1 envelope is rejected
      // instead of being returned as a secret. The file is left untouched.
      return Effect.fail(
        new SecretStoreDecodeError({
          resource: `secret ${name}`,
          cause: new Error("Secret file is not an EXS1 envelope; refusing to read it."),
        }),
      );
    }
    const keys = [kek, ...readFallbackKeks].filter((key): key is Uint8Array => key !== undefined);
    if (keys.length === 0) {
      return Effect.fail(
        new SecretStoreDecodeError({
          resource: `secret ${name}`,
          cause: new Error("Encrypted secret cannot be decrypted without a secret store key."),
        }),
      );
    }
    for (const key of keys) {
      const plaintext = decryptEnvelope(name, stored, key);
      if (plaintext !== undefined) {
        return Effect.succeed(plaintext);
      }
    }
    return Effect.fail(
      new SecretStoreDecodeError({
        resource: `secret ${name}`,
        cause: new Error("AES-256-GCM authentication or decryption failed."),
      }),
    );
  };

  const get: ServerSecretStore["Service"]["get"] = (name) =>
    resolveSecretPath(name).pipe(
      Effect.flatMap((secretPath) =>
        fileSystem.readFile(secretPath).pipe(
          // Decode failures propagate unchanged; only file-system failures are mapped here.
          Effect.matchEffect({
            onSuccess: (bytes) => decryptSecret(name, Uint8Array.from(bytes)).pipe(Effect.asSome),
            onFailure: (cause) =>
              cause.reason._tag === "NotFound"
                ? Effect.succeedNone
                : Effect.fail(
                    new SecretStoreReadError({
                      resource: `secret ${name}`,
                      cause,
                    }),
                  ),
          }),
        ),
      ),
      Effect.withSpan("ServerSecretStore.get"),
    );

  // Never replace an envelope that the current key cannot authenticate (wrong KEK, or a
  // different key than the one that wrote it).
  const assertReplaceable = (
    name: string,
    secretPath: string,
  ): Effect.Effect<void, SecretStoreReadError | SecretStoreDecodeError> =>
    fileSystem.readFile(secretPath).pipe(
      Effect.matchEffect({
        onSuccess: (bytes) =>
          hasEnvelopeMagic(bytes)
            ? decryptSecret(name, Uint8Array.from(bytes)).pipe(Effect.asVoid)
            : Effect.void,
        onFailure: (cause) =>
          cause.reason._tag === "NotFound"
            ? Effect.void
            : Effect.fail(new SecretStoreReadError({ resource: `secret ${name}`, cause })),
      }),
    );

  const set: ServerSecretStore["Service"]["set"] = (name, value) =>
    resolveSecretPath(name).pipe(
      Effect.flatMap((secretPath) =>
        encryptSecret(name, value).pipe(
          Effect.flatMap((payload) =>
            assertReplaceable(name, secretPath).pipe(
              Effect.flatMap(() => setAt(name, secretPath, payload)),
            ),
          ),
        ),
      ),
      Effect.withSpan("ServerSecretStore.set"),
    );

  const setAt = (name: string, secretPath: string, value: Uint8Array) =>
    crypto.uuidV4().pipe(
      Effect.mapError(
        (cause) =>
          new SecretStoreTemporaryPathError({
            resource: `secret ${name}`,
            cause,
          }),
      ),
      Effect.flatMap((uuid) => {
        const tempPath = `${secretPath}.${uuid}.tmp`;
        let ownsTempFile = false;
        return Effect.gen(function* () {
          yield* Effect.scoped(
            Effect.uninterruptibleMask((restore) =>
              Effect.gen(function* () {
                const file = yield* fileSystem.open(tempPath, { flag: "wx", mode: 0o600 });
                ownsTempFile = true;
                yield* restore(file.writeAll(value).pipe(Effect.andThen(file.sync)));
              }),
            ),
          );
          yield* fileSystem.chmod(tempPath, 0o600);
          yield* fileSystem.rename(tempPath, secretPath);
          yield* fileSystem.chmod(secretPath, 0o600);
        }).pipe(
          Effect.ensuring(
            Effect.suspend(() =>
              ownsTempFile ? fileSystem.remove(tempPath).pipe(Effect.ignore) : Effect.void,
            ),
          ),
          Effect.mapError(
            (cause) =>
              new SecretStorePersistError({
                resource: `secret ${name}`,
                cause,
              }),
          ),
        );
      }),
    );

  // `link` publishes the fully written temp file under the final name, or fails with
  // AlreadyExists, so a concurrent reader never observes a partially written secret.
  const create: ServerSecretStore["Service"]["create"] = (name, value) =>
    resolveSecretPath(name).pipe(
      Effect.flatMap((secretPath) =>
        encryptSecret(name, value).pipe(
          Effect.flatMap((payload) => createAt(name, secretPath, payload)),
        ),
      ),
    );

  const createAt = (name: string, secretPath: string, value: Uint8Array) =>
    crypto.uuidV4().pipe(
      Effect.mapError(
        (cause) =>
          new SecretStoreTemporaryPathError({
            resource: `secret ${name}`,
            cause,
          }),
      ),
      Effect.flatMap((uuid) => {
        const tempPath = `${secretPath}.${uuid}.tmp`;
        return Effect.gen(function* () {
          yield* Effect.scoped(
            Effect.gen(function* () {
              const file = yield* fileSystem.open(tempPath, { flag: "wx", mode: 0o600 });
              yield* file.writeAll(value);
              yield* file.sync;
            }),
          );
          yield* fileSystem.chmod(tempPath, 0o600);
          yield* fileSystem.link(tempPath, secretPath);
        }).pipe(
          Effect.ensuring(fileSystem.remove(tempPath).pipe(Effect.ignore)),
          Effect.mapError(
            (cause) =>
              new SecretStorePersistError({
                resource: `secret ${name}`,
                cause,
              }),
          ),
        );
      }),
    );

  const getOrCreateRandom: ServerSecretStore["Service"]["getOrCreateRandom"] = (name, bytes) =>
    get(name).pipe(
      // Older builds could persist a 0-byte secret, which is never a usable key. Re-read under
      // the permit, and keep it until an interrupted removal settles, so a caller that saw the
      // empty file cannot remove a key another caller created.
      Effect.filterOrElse(isMissingOrNonEmpty, () =>
        emptySecretRepair.withPermits(1)(
          get(name).pipe(
            Effect.filterOrElse(isMissingOrNonEmpty, () =>
              remove(name).pipe(Effect.as(Option.none<Uint8Array>())),
            ),
            Effect.uninterruptible,
          ),
        ),
      ),
      Effect.flatMap(
        Option.match({
          onSome: Effect.succeed,
          onNone: () =>
            crypto.randomBytes(bytes).pipe(
              Effect.mapError(
                (cause) =>
                  new SecretStoreRandomGenerationError({
                    resource: `secret ${name}`,
                    cause,
                  }),
              ),
              Effect.flatMap((generated) =>
                create(name, generated).pipe(
                  Effect.as(Uint8Array.from(generated)),
                  Effect.catchIf(isSecretStoreError, (error) =>
                    isSecretAlreadyExistsError(error)
                      ? get(name).pipe(
                          Effect.flatMap(
                            Option.match({
                              onSome: Effect.succeed,
                              onNone: () =>
                                Effect.fail(
                                  new SecretStoreConcurrentReadError({
                                    resource: `secret ${name}`,
                                  }),
                                ),
                            }),
                          ),
                        )
                      : Effect.fail(error),
                  ),
                ),
              ),
            ),
        }),
      ),
      Effect.withSpan("ServerSecretStore.getOrCreateRandom"),
    );

  const remove: ServerSecretStore["Service"]["remove"] = (name) =>
    resolveSecretPath(name).pipe(
      Effect.flatMap((secretPath) =>
        fileSystem.remove(secretPath).pipe(
          Effect.catch((cause) =>
            cause.reason._tag === "NotFound"
              ? Effect.void
              : Effect.fail(
                  new SecretStoreRemoveError({
                    resource: `secret ${name}`,
                    cause,
                  }),
                ),
          ),
        ),
      ),
      Effect.withSpan("ServerSecretStore.remove"),
    );

  return ServerSecretStore.of({
    directory: serverConfig.secretsDir,
    get,
    set,
    create,
    getOrCreateRandom,
    remove,
  });
});

export const layer = Layer.effect(ServerSecretStore, make);

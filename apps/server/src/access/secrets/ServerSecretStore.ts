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

import * as ServerConfig from "../../platform/config/ServerConfig.ts";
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

const hasEnvelopeMagic = (bytes: Uint8Array): boolean =>
  bytes.byteLength >= ENVELOPE_MAGIC.byteLength &&
  bytes[0] === ENVELOPE_MAGIC[0] &&
  bytes[1] === ENVELOPE_MAGIC[1] &&
  bytes[2] === ENVELOPE_MAGIC[2] &&
  bytes[3] === ENVELOPE_MAGIC[3];

const secretEnvelopeAad = (name: string): Buffer => Buffer.from(`exodus:secret:v1:${name}`, "utf8");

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
  const kek = configuredKek !== undefined ? Uint8Array.from(configuredKek) : undefined;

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
      return Effect.succeed(plaintext);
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
            const cipher = NodeCrypto.createCipheriv("aes-256-gcm", kek, iv, {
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
      // Legacy plaintext .bin compatibility: return as-is without mutating disk on read;
      // the next write automatically upgrades the secret to an EXS1 encrypted envelope.
      return Effect.succeed(Uint8Array.from(stored));
    }
    if (kek === undefined) {
      return Effect.fail(
        new SecretStoreDecodeError({
          resource: `secret ${name}`,
          cause: new Error("Encrypted secret cannot be decrypted without a secret store key."),
        }),
      );
    }
    if (
      stored.byteLength < ENVELOPE_HEADER_BYTES ||
      stored[ENVELOPE_MAGIC.byteLength] !== ENVELOPE_VERSION
    ) {
      return Effect.fail(
        new SecretStoreDecodeError({
          resource: `secret ${name}`,
          cause: new Error("Unsupported or truncated secret envelope."),
        }),
      );
    }
    const ivStart = ENVELOPE_MAGIC.byteLength + 1;
    const tagStart = ivStart + ENVELOPE_IV_BYTES;
    const iv = stored.subarray(ivStart, tagStart);
    const authTag = stored.subarray(tagStart, ENVELOPE_HEADER_BYTES);
    const ciphertext = stored.subarray(ENVELOPE_HEADER_BYTES);
    return Effect.try({
      try: () => {
        const decipher = NodeCrypto.createDecipheriv("aes-256-gcm", kek, iv, {
          authTagLength: ENVELOPE_TAG_BYTES,
        });
        decipher.setAAD(secretEnvelopeAad(name));
        decipher.setAuthTag(authTag);
        const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        return Uint8Array.from(plaintext);
      },
      catch: () =>
        new SecretStoreDecodeError({
          resource: `secret ${name}`,
          cause: new Error("AES-256-GCM authentication or decryption failed."),
        }),
    });
  };

  const get: ServerSecretStore["Service"]["get"] = (name) =>
    resolveSecretPath(name).pipe(
      Effect.flatMap((secretPath) =>
        fileSystem.readFile(secretPath).pipe(
          Effect.flatMap((bytes) =>
            decryptSecret(name, Uint8Array.from(bytes)).pipe(Effect.map(Option.some)),
          ),
          Effect.catch((cause) =>
            isSecretStoreError(cause)
              ? Effect.fail(cause)
              : cause.reason._tag === "NotFound"
                ? Effect.succeedNone
                : Effect.fail(
                    new SecretStoreReadError({
                      resource: `secret ${name}`,
                      cause,
                    }),
                  ),
          ),
        ),
      ),
      Effect.withSpan("ServerSecretStore.get"),
    );

  const set: ServerSecretStore["Service"]["set"] = (name, value) =>
    resolveSecretPath(name).pipe(
      Effect.flatMap((secretPath) =>
        encryptSecret(name, value).pipe(
          Effect.flatMap((payload) => setAt(name, secretPath, payload)),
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

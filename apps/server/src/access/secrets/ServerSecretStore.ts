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

const sameKek = (a: Uint8Array, b: Uint8Array): boolean =>
  a.byteLength === b.byteLength && NodeCrypto.timingSafeEqual(a, b);

const encryptEnvelope = (
  name: string,
  plaintext: Uint8Array,
  key: Uint8Array,
  iv: Uint8Array,
): Uint8Array => {
  const cipher = NodeCrypto.createCipheriv("aes-256-gcm", key, iv, {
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

  // CLI and desktop share one KEK: the OS keyring entry for this userdata, else a locally
  // generated 0600 file beside secrets. Envelopes under an older KEK are re-encrypted under
  // the shared KEK before that older key file is removed. Never write the bootstrap KEK.
  const localKekPath = path.join(path.dirname(serverConfig.secretsDir), LOCAL_KEK_FILE_NAME);
  const keyringAccount = path.dirname(serverConfig.secretsDir);
  const bootstrapKek = kek;
  const injectedKeyring = yield* Effect.serviceOption(SecretStoreKeyring.SecretStoreKeyring);
  const keyring = Option.getOrElse(
    injectedKeyring,
    () => SecretStoreKeyring.defaultSecretStoreKeyring,
  );
  const checkFilePermissions = (yield* HostProcess.Platform) !== "win32";

  // Accepts only a regular (non-symlink) 0600 file holding exactly one KEK.
  const readKekFile = Effect.fn("readKekFile")(function* (filePath: string) {
    return yield* readKekFileBody(filePath).pipe(
      Effect.orElseSucceed((): LocalKekState => ({ status: "unusable" })),
    );
  });
  const readKekFileBody = Effect.fn("readKekFileBody")(function* (filePath: string) {
    const info = yield* fileSystem.lstat(filePath).pipe(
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
    const bytes = yield* fileSystem.readFile(filePath);
    return bytes.byteLength === SECRET_STORE_KEK_BYTES
      ? ({ status: "ok", kek: new Uint8Array(bytes) } as const)
      : ({ status: "unusable" } as const);
  });
  const readLocalKek = readKekFile(localKekPath);
  // Holds the replacement local KEK while envelopes are migrated to it (case 2).
  const nextKekPath = `${localKekPath}.next`;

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

  // Writes a 0600 key file atomically. `replace` swaps an existing file; otherwise an
  // existing file wins and is left untouched.
  const writeKekFile = (filePath: string, bytes: Uint8Array, replace: boolean) =>
    crypto.uuidV4().pipe(
      Effect.flatMap((uuid) => {
        const tempPath = `${filePath}.${uuid}.tmp`;
        return Effect.gen(function* () {
          yield* Effect.scoped(
            Effect.gen(function* () {
              const file = yield* fileSystem.open(tempPath, { flag: "wx", mode: 0o600 });
              yield* file.writeAll(bytes);
              yield* file.sync;
            }),
          );
          yield* fileSystem.chmod(tempPath, 0o600);
          if (replace) {
            yield* fileSystem.rename(tempPath, filePath);
          } else {
            yield* fileSystem.link(tempPath, filePath);
          }
          yield* fileSystem.chmod(filePath, 0o600).pipe(Effect.ignore);
          return true;
        }).pipe(
          Effect.ensuring(fileSystem.remove(tempPath).pipe(Effect.ignore)),
          Effect.orElseSucceed(() => false),
        );
      }),
      Effect.orElseSucceed(() => false),
    );
  const persistLocalKek = (bytes: Uint8Array) => writeKekFile(localKekPath, bytes, false);

  const generateKek = crypto
    .randomBytes(SECRET_STORE_KEK_BYTES)
    .pipe(Effect.orElseSucceed(() => undefined));

  // Generates and persists a local KEK, or adopts whatever another process persisted.
  const createLocalKek = Effect.gen(function* () {
    const generated = yield* generateKek;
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

  const removeKekFile = (filePath: string) =>
    fileSystem.remove(filePath, { force: true }).pipe(Effect.ignore);

  const replaceFileAtomically = (target: string, bytes: Uint8Array) =>
    crypto.uuidV4().pipe(
      Effect.flatMap((uuid) => {
        const tempPath = `${target}.${uuid}.tmp`;
        return Effect.gen(function* () {
          yield* Effect.scoped(
            Effect.gen(function* () {
              const file = yield* fileSystem.open(tempPath, { flag: "wx", mode: 0o600 });
              yield* file.writeAll(bytes);
              yield* file.sync;
            }),
          );
          yield* fileSystem.rename(tempPath, target);
          yield* fileSystem.chmod(target, 0o600).pipe(Effect.ignore);
          return true;
        }).pipe(
          Effect.ensuring(fileSystem.remove(tempPath).pipe(Effect.ignore)),
          Effect.orElseSucceed(() => false),
        );
      }),
      Effect.orElseSucceed(() => false),
    );

  // Re-encrypts EXS1 envelopes that `to` cannot open but one of `from` can. Anything else
  // (already migrated, undecryptable, or not EXS1) is left untouched. Reports whether any
  // envelope still authenticates only with an old key afterwards.
  const migrateEnvelopes = Effect.fn("migrateEnvelopes")(function* (
    from: ReadonlyArray<Uint8Array>,
    to: Uint8Array,
  ) {
    const entries = yield* fileSystem
      .readDirectory(serverConfig.secretsDir)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    let remainingOld = false;
    for (const entry of entries) {
      if (!entry.endsWith(".bin")) continue;
      const name = entry.slice(0, -4);
      const filePath = path.join(serverConfig.secretsDir, entry);
      const bytes = yield* fileSystem
        .readFile(filePath)
        .pipe(Effect.orElseSucceed(() => undefined));
      if (bytes === undefined || !hasEnvelopeMagic(bytes)) continue;
      const stored = Uint8Array.from(bytes);
      if (decryptEnvelope(name, stored, to) !== undefined) continue;
      let plaintext: Uint8Array | undefined;
      for (const key of from) {
        plaintext = decryptEnvelope(name, stored, key);
        if (plaintext !== undefined) break;
      }
      if (plaintext === undefined) continue;
      const iv = yield* crypto
        .randomBytes(ENVELOPE_IV_BYTES)
        .pipe(Effect.orElseSucceed(() => undefined));
      const rewritten =
        iv === undefined
          ? false
          : yield* replaceFileAtomically(filePath, encryptEnvelope(name, plaintext, to, iv)).pipe(
              Effect.orElseSucceed(() => false),
            );
      if (!rewritten) remainingOld = true;
    }
    return { remainingOld };
  });

  {
    const stored = yield* keyring.get(keyringAccount);
    const local = yield* readLocalKek;
    const localKek = local.status === "ok" ? new Uint8Array(local.kek) : undefined;
    const next = yield* readKekFile(nextKekPath);
    const nextKek = next.status === "ok" ? new Uint8Array(next.kek) : undefined;

    // Migrates envelopes from `oldKeys` to `target`; removes the local file only when no
    // envelope still needs an old key.
    const migrateThenRemoveLocal = Effect.fn("migrateThenRemoveLocal")(function* (
      oldKeys: ReadonlyArray<Uint8Array>,
      target: Uint8Array,
    ) {
      const result = yield* migrateEnvelopes(oldKeys, target);
      if (!result.remainingOld) yield* removeKekFile(localKekPath);
    });

    if (stored.status !== "unavailable") {
      if (bootstrapKek !== undefined) {
        // The desktop KEK wins over any other entry, e.g. a WSL backend's Linux keyring.
        kek = bootstrapKek;
        const same =
          stored.status === "found" &&
          stored.kek.byteLength === SECRET_STORE_KEK_BYTES &&
          NodeCrypto.timingSafeEqual(stored.kek, bootstrapKek);
        if (!same) yield* keyring.set(keyringAccount, bootstrapKek);
      } else if (stored.status === "found" && stored.kek.byteLength === SECRET_STORE_KEK_BYTES) {
        kek = new Uint8Array(stored.kek);
      } else {
        // Keyring usable but empty: seed it with a fresh KEK.
        const candidate = yield* generateKek;
        kek = candidate === undefined ? undefined : yield* storeInKeyring(candidate);
      }
      if (kek !== undefined && local.status !== "missing") {
        const oldKeys = [
          ...(localKek === undefined ? [] : [localKek]),
          ...(nextKek === undefined ? [] : [nextKek]),
        ];
        if (oldKeys.length === 0 || oldKeys.every((key) => sameKek(key, kek!))) {
          yield* removeKekFile(localKekPath);
        } else {
          yield* migrateThenRemoveLocal(oldKeys, kek);
        }
        // migrateThenRemoveLocal already migrated staged-KEK envelopes; if any remain, or the
        // staged file is unreadable, keep it so the next start can retry.
        if (
          nextKek !== undefined &&
          (sameKek(nextKek, kek) || !(yield* migrateEnvelopes([nextKek], kek)).remainingOld)
        ) {
          yield* removeKekFile(nextKekPath);
        }
      } else if (kek !== undefined && nextKek !== undefined) {
        const result = yield* migrateEnvelopes([nextKek], kek);
        if (!result.remainingOld) yield* removeKekFile(nextKekPath);
      }
    } else if (bootstrapKek !== undefined) {
      if (nextKek !== undefined && (localKek === undefined || sameKek(localKek, bootstrapKek))) {
        // Resume case 2 or 3 interrupted after the replacement KEK was staged.
        kek = nextKek;
        const result = yield* migrateEnvelopes([bootstrapKek], nextKek);
        if (!result.remainingOld && (yield* writeKekFile(localKekPath, nextKek, true))) {
          yield* removeKekFile(nextKekPath);
        }
      } else if (localKek !== undefined && !sameKek(localKek, bootstrapKek)) {
        // Case 1: keep the CLI's local KEK and move bootstrap envelopes onto it.
        kek = localKek;
        yield* migrateEnvelopes([bootstrapKek], localKek);
        // Move envelopes under a staged KEK onto the kept local KEK before dropping the stage.
        if (
          nextKek !== undefined &&
          (sameKek(nextKek, localKek) ||
            !(yield* migrateEnvelopes([nextKek], localKek)).remainingOld)
        ) {
          yield* removeKekFile(nextKekPath);
        }
      } else if (localKek !== undefined) {
        // Case 2: the local file is a plaintext copy of the bootstrap KEK. Stage a new local
        // KEK, migrate, and only then replace the file.
        const generated = yield* generateKek;
        if (
          generated !== undefined &&
          !sameKek(generated, bootstrapKek) &&
          (yield* writeKekFile(nextKekPath, generated, false))
        ) {
          kek = new Uint8Array(generated);
          const result = yield* migrateEnvelopes([bootstrapKek], generated);
          if (!result.remainingOld && (yield* writeKekFile(localKekPath, generated, true))) {
            yield* removeKekFile(nextKekPath);
          }
        } else {
          const raced = yield* readKekFile(nextKekPath);
          kek = raced.status === "ok" ? new Uint8Array(raced.kek) : bootstrapKek;
        }
      } else if (local.status === "missing") {
        // Case 3: create a fresh local KEK, never a copy of the bootstrap KEK.
        const generated = yield* generateKek;
        if (generated !== undefined && (yield* persistLocalKek(generated))) {
          kek = new Uint8Array(generated);
        } else {
          const raced = yield* readLocalKek;
          kek = raced.status === "ok" ? new Uint8Array(raced.kek) : undefined;
        }
        if (kek !== undefined && !sameKek(kek, bootstrapKek)) {
          yield* migrateEnvelopes([bootstrapKek], kek);
        }
      } else {
        // Unusable local KEK file (symlink or wrong mode): keep the bootstrap KEK in memory.
        kek = bootstrapKek;
      }
    } else {
      if (nextKek !== undefined && local.status === "missing") {
        if (yield* persistLocalKek(nextKek)) yield* removeKekFile(nextKekPath);
      }
      const current = yield* readLocalKek;
      if (nextKek !== undefined && current.status === "ok" && !sameKek(nextKek, current.kek)) {
        // The CLI cannot tell whether the local file is a plaintext desktop KEK copy. A staged
        // KEK different from it means a case 2 rotation was interrupted: finish it instead of
        // moving staged-KEK envelopes back onto the old local KEK.
        kek = nextKek;
        const result = yield* migrateEnvelopes([new Uint8Array(current.kek)], nextKek);
        if (!result.remainingOld && (yield* writeKekFile(localKekPath, nextKek, true))) {
          yield* removeKekFile(nextKekPath);
        }
      } else {
        if (current.status === "ok") {
          kek = new Uint8Array(current.kek);
        } else if (current.status === "missing" && !(yield* secretsContainEnvelope)) {
          kek = yield* createLocalKek;
        } else {
          kek = undefined;
        }
        // A staged KEK equal to the local file is not a new rotation key; it is dropped.
        if (nextKek !== undefined && kek !== undefined && sameKek(nextKek, kek)) {
          yield* removeKekFile(nextKekPath);
        }
      }
    }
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
            return encryptEnvelope(name, plaintext, new Uint8Array(kek), iv);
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
    if (kek === undefined) {
      return Effect.fail(
        new SecretStoreDecodeError({
          resource: `secret ${name}`,
          cause: new Error("Encrypted secret cannot be decrypted without a secret store key."),
        }),
      );
    }
    const plaintext = decryptEnvelope(name, stored, kek);
    if (plaintext !== undefined) {
      return Effect.succeed(plaintext);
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

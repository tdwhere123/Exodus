import * as NodeModule from "node:module";
import * as NodeOS from "node:os";

import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";

const SECRET_STORE_KEYRING_SERVICE = "exodus-secret-store-kek";

/** Result of a keyring lookup: the stored KEK, no entry yet, or the keyring itself is unusable. */
export type KeyringLookup =
  | { readonly status: "found"; readonly kek: Uint8Array }
  | { readonly status: "missing" }
  | { readonly status: "unavailable" };

export interface SecretStoreKeyringShape {
  /** `account` identifies the userdata directory this KEK belongs to. */
  readonly get: (account: string) => Effect.Effect<KeyringLookup>;
  /** Stores the KEK. Returns false when the keyring is unusable. */
  readonly set: (account: string, kek: Uint8Array) => Effect.Effect<boolean>;
}

/** Injectable system keyring access, so tests never touch the real user keyring. */
export class SecretStoreKeyring extends Context.Service<
  SecretStoreKeyring,
  SecretStoreKeyringShape
>()("@exodus/server/access/secrets/SecretStoreKeyring") {}

class KeyringAccessError extends Schema.TaggedError<KeyringAccessError>()("KeyringAccessError", {
  cause: Schema.Unknown,
}) {}

const isMissingEntry = (error: KeyringAccessError): boolean =>
  /no\s*entry|not\s*found/i.test(error.cause instanceof Error ? error.cause.message : "");

const toBase64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");

/**
 * Tests spawn the CLI with a replaced environment, so VITEST is not visible there. Test
 * userdata lives under the OS temp directory; never reach the real keyring for it.
 */
const isTestUserdata = (account: string): boolean => {
  const trim = (value: string) => value.replace(/[\\/]+$/, "");
  const root = trim(NodeOS.tmpdir());
  const target = trim(account);
  return (
    root !== "" &&
    (target === root || target.startsWith(`${root}/`) || target.startsWith(`${root}\\`))
  );
};

// The native binding lives beside the single-executable CLI. Load only for real OS requests.
const requireKeyring = NodeModule.createRequire(import.meta.url);
function keyringEntry(account: string) {
  const { AsyncEntry } = requireKeyring("@napi-rs/keyring") as typeof import("@napi-rs/keyring");
  return new AsyncEntry(SECRET_STORE_KEYRING_SERVICE, account);
}

const systemSecretStoreKeyring: SecretStoreKeyringShape = {
  get: (account) =>
    isTestUserdata(account)
      ? Effect.succeed<KeyringLookup>({ status: "unavailable" })
      : Effect.tryPromise({
          try: () => keyringEntry(account).getPassword(),
          catch: (cause) => new KeyringAccessError({ cause }),
        }).pipe(
          Effect.map((password): KeyringLookup =>
            password === undefined || password === null || password === ""
              ? { status: "missing" }
              : { status: "found", kek: Uint8Array.from(Buffer.from(password, "base64")) },
          ),
          Effect.catch((error) =>
            Effect.succeed<KeyringLookup>(
              isMissingEntry(error) ? { status: "missing" } : { status: "unavailable" },
            ),
          ),
        ),
  set: (account, kek) =>
    isTestUserdata(account)
      ? Effect.succeed(false)
      : Effect.tryPromise({
          try: () => keyringEntry(account).setPassword(toBase64(kek)),
          catch: (cause) => new KeyringAccessError({ cause }),
        }).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        ),
};

/** Tests never reach the OS keyring unless they inject a fake. */
const unavailableSecretStoreKeyring: SecretStoreKeyringShape = {
  get: () => Effect.succeed<KeyringLookup>({ status: "unavailable" }),
  set: () => Effect.succeed(false),
};

export const defaultSecretStoreKeyring: SecretStoreKeyringShape =
  process.env.VITEST === undefined ? systemSecretStoreKeyring : unavailableSecretStoreKeyring;

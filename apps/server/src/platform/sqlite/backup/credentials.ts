// @effect-diagnostics nodeBuiltinImport:off -- credential packages use Node's scrypt and AES-256-GCM.
import * as NodeCrypto from "node:crypto";

import * as Schema from "effect/Schema";

const MAGIC = Buffer.from("EXB1");
const CREDENTIAL_KDF = { n: 16_384, r: 8, p: 1 } as const;

export class CredentialCryptoError extends Schema.TaggedError<CredentialCryptoError>()(
  "CredentialCryptoError",
  { message: Schema.String },
) {}

const keyFrom = (passphrase: string, salt: Buffer) =>
  NodeCrypto.scryptSync(passphrase, salt, 32, {
    N: CREDENTIAL_KDF.n,
    r: CREDENTIAL_KDF.r,
    p: CREDENTIAL_KDF.p,
    maxmem: 64 * 1024 * 1024,
  });

export const encryptCredentialPackage = (plain: Buffer, passphrase: string) => {
  if (passphrase.length === 0)
    throw new CredentialCryptoError({ message: "A passphrase is required." });
  const salt = NodeCrypto.randomBytes(16);
  const iv = NodeCrypto.randomBytes(12);
  const key = keyFrom(passphrase, salt);
  try {
    const cipher = NodeCrypto.createCipheriv("aes-256-gcm", key, iv);
    const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    const header = Buffer.alloc(16);
    MAGIC.copy(header, 0);
    header.writeUInt32LE(CREDENTIAL_KDF.n, 4);
    header.writeUInt32LE(CREDENTIAL_KDF.r, 8);
    header.writeUInt32LE(CREDENTIAL_KDF.p, 12);
    return Buffer.concat([header, salt, iv, ciphertext, tag]);
  } finally {
    key.fill(0);
  }
};

export const decryptCredentialPackage = (payload: Buffer, passphrase: string) => {
  if (payload.length < 16 + 16 + 12 + 16 || !payload.subarray(0, 4).equals(MAGIC)) {
    throw new CredentialCryptoError({
      message: "The credential package is not an Exodus backup secret.",
    });
  }
  const n = payload.readUInt32LE(4);
  const r = payload.readUInt32LE(8);
  const p = payload.readUInt32LE(12);
  if (n !== CREDENTIAL_KDF.n || r !== CREDENTIAL_KDF.r || p !== CREDENTIAL_KDF.p || n > 1 << 20) {
    throw new CredentialCryptoError({
      message: "The credential package uses an unsupported key derivation.",
    });
  }
  const salt = payload.subarray(16, 32);
  const iv = payload.subarray(32, 44);
  const tag = payload.subarray(payload.length - 16);
  const ciphertext = payload.subarray(44, payload.length - 16);
  const key = keyFrom(passphrase, salt);
  try {
    const decipher = NodeCrypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new CredentialCryptoError({ message: "The passphrase was rejected." });
  } finally {
    key.fill(0);
  }
};

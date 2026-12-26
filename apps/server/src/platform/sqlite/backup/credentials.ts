// @effect-diagnostics nodeBuiltinImport:off -- credential packages use Node's scrypt and AES-256-GCM.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { BackupError } from "@exodus/contracts/host";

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

// The outer envelope is streamed. Never hand unauthenticated plaintext to the tar reader.
const ARCHIVE_MAGIC = Buffer.from("EXODUS01");
export async function sealArchive(source: string, destination: string, passphrase: string) {
  const salt = NodeCrypto.randomBytes(16);
  const iv = NodeCrypto.randomBytes(12);
  const key = keyFrom(passphrase, salt);
  const cipher = NodeCrypto.createCipheriv("aes-256-gcm", key, iv);
  key.fill(0);
  const output = await NodeFSP.open(destination, "wx", 0o600);
  try {
    await output.writeFile(Buffer.concat([ARCHIVE_MAGIC, salt, iv]));
    for await (const chunk of NodeFS.createReadStream(source))
      await output.writeFile(cipher.update(chunk));
    await output.writeFile(Buffer.concat([cipher.final(), cipher.getAuthTag()]));
  } finally {
    await output.close();
  }
}

export async function openArchive(source: string, stage: string, passphrase?: string) {
  const input = await NodeFSP.open(source, "r");
  try {
    const header = Buffer.alloc(36);
    const { bytesRead } = await input.read(header);
    if (!header.subarray(0, 8).equals(ARCHIVE_MAGIC)) return source;
    const { size } = await input.stat();
    if (!passphrase || bytesRead !== 36 || size <= 52) throw rejected();
    const tag = Buffer.alloc(16);
    await input.read(tag, 0, 16, size - 16);
    const key = keyFrom(passphrase, header.subarray(8, 24));
    const decipher = NodeCrypto.createDecipheriv("aes-256-gcm", key, header.subarray(24));
    key.fill(0);
    decipher.setAuthTag(tag);
    const destination = NodePath.join(stage, "unsealed.tar.gz");
    const output = await NodeFSP.open(destination, "wx", 0o600);
    try {
      for await (const chunk of input.createReadStream({
        start: 36,
        end: size - 17,
        autoClose: false,
      })) {
        await output.writeFile(decipher.update(chunk));
      }
      let tail;
      try {
        tail = decipher.final();
      } catch {
        throw rejected();
      }
      await output.writeFile(tail);
    } finally {
      await output.close();
    }
    return destination;
  } finally {
    await input.close();
  }
}
const rejected = () =>
  new BackupError({
    code: "PASSPHRASE_REJECTED",
    detail: "The encrypted archive could not be unlocked.",
  });

const isCredentialCryptoError = Schema.is(CredentialCryptoError);
export const decryptCredentials = async (packaged: string, passphrase: string | undefined) => {
  if (passphrase === undefined || passphrase.length === 0) {
    throw new BackupError({
      code: "PASSPHRASE_REJECTED",
      detail: "This backup's credential package needs the passphrase that created it.",
    });
  }
  try {
    return decryptCredentialPackage(await NodeFSP.readFile(packaged), passphrase);
  } catch (cause) {
    if (isCredentialCryptoError(cause)) {
      throw new BackupError({
        code: "PASSPHRASE_REJECTED",
        detail: "The passphrase was rejected.",
      });
    }
    throw cause;
  }
};

// @effect-diagnostics nodeBuiltinImport:off - Node crypto for persisted one-time pairing credential digests.
import * as NodeCrypto from "node:crypto";

export const pairingCredentialDigest = (credential: string): string =>
  NodeCrypto.createHash("sha256").update(credential, "utf8").digest("hex");

// @effect-diagnostics-next-line nodeBuiltinImport:off -- Constant-time HMAC verification and SHA-256 comparison execute synchronously without Effect layers.
import * as NodeCrypto from "node:crypto";
import * as Base64 from "effect/encoding/Base64";
import * as Hex from "effect/encoding/Hex";
import * as Result from "effect/Result";

import type { WebhookSignatureConfig } from "./definition.ts";

export interface WebhookSignatureVerificationInput {
  readonly signature: WebhookSignatureConfig;
  readonly secret: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

function findHeaderCaseInsensitive(
  headers: Readonly<Record<string, string>>,
  headerName: string,
): string | undefined {
  const target = headerName.toLowerCase();
  if (Object.hasOwn(headers, target)) return headers[target];
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === target) return value;
  }
  return undefined;
}

function decodeSignatureTag(
  candidate: string,
  encoding: WebhookSignatureConfig["encoding"],
): Uint8Array | null {
  if (/[\r\n]/.test(candidate)) return null;
  const decoded =
    encoding === "hex" ? Hex.decode(candidate.toLowerCase()) : Base64.decode(candidate);
  return Result.isSuccess(decoded) ? decoded.success : null;
}

/** Compares SHA-256 digests so comparison timing does not reveal string lengths. */
export function constantTimeEquals(left: string, right: string): boolean {
  const leftDigest = NodeCrypto.createHash("sha256").update(left, "utf8").digest();
  const rightDigest = NodeCrypto.createHash("sha256").update(right, "utf8").digest();
  return NodeCrypto.timingSafeEqual(leftDigest, rightDigest);
}

export function verifyWebhookSignature(input: WebhookSignatureVerificationInput): boolean {
  if (input.secret === "") return false;
  const received = findHeaderCaseInsensitive(input.headers, input.signature.header);
  if (received === undefined) return false;

  const trimmed = received.trim();
  const prefix = input.signature.prefix;
  if (prefix !== "" && !trimmed.toLowerCase().startsWith(prefix.toLowerCase())) return false;

  const candidate = trimmed.slice(prefix.length);
  const decodedTag = decodeSignatureTag(candidate, input.signature.encoding);
  if (decodedTag === null) return false;

  const expectedTag = NodeCrypto.createHmac("sha256", Buffer.from(input.secret, "utf8"))
    .update(input.body)
    .digest();
  if (decodedTag.length !== expectedTag.length) return false;
  return NodeCrypto.timingSafeEqual(expectedTag, decodedTag);
}

import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";

export function sha256Hex(value: string): string {
  return bytesToHex(sha256(new TextEncoder().encode(value)));
}

/** Catalog presentation order and schema declaration order are independent. */
export function encodeRegistryConfig(
  values: Readonly<Record<string, string>>,
  configVersion: number,
) {
  const keys = Object.keys(values).sort();
  const body = JSON.stringify(values, keys);
  const hash = sha256Hex(body);
  const first = keys[0];
  const fallback = first === undefined ? undefined : values[first];
  return {
    targetKey: values.url ?? values.feedUrl ?? values.directory ?? fallback ?? body,
    credentialScopeKey: `registry:${hash}`,
    filterDigest: `registry:v${configVersion}:${hash}:${body}`,
  };
}

export function readRegistryConfig(record: ReturnType<typeof encodeRegistryConfig>) {
  const match = /^registry:v([1-9]\d*):[0-9a-f]{64}:(.+)$/s.exec(record.filterDigest);
  if (!match) return undefined;
  const configVersion = Number(match[1]);
  if (!Number.isSafeInteger(configVersion)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(match[2]!) as unknown;
  } catch {
    return undefined;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const entries = Object.entries(parsed);
  if (
    entries.length === 0 ||
    entries.some(
      ([key, value]) =>
        key === "__proto__" || typeof value !== "string" || !value || value !== value.trim(),
    )
  )
    return undefined;
  const values = parsed as Readonly<Record<string, string>>;
  const canonical = encodeRegistryConfig(values, configVersion);
  return canonical.filterDigest === record.filterDigest &&
    canonical.credentialScopeKey === record.credentialScopeKey &&
    canonical.targetKey === record.targetKey
    ? { configVersion, values }
    : undefined;
}

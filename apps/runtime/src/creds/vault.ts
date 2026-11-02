import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { ErrorCode } from "@exodus/contracts";

export type ProviderSecret = {
  apiKey: string;
};

export type VaultDoc = {
  version: 1;
  secrets: Record<string, ProviderSecret>;
};

export type VaultResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: typeof ErrorCode.STORAGE_UNAVAILABLE | typeof ErrorCode.VALIDATION; detail: string };

function emptyVault(): VaultDoc {
  return { version: 1, secrets: {} };
}

function parseVault(raw: string): VaultResult<VaultDoc> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, code: ErrorCode.STORAGE_UNAVAILABLE, detail: "credentials vault is not valid JSON" };
  }
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    (parsed as { version?: unknown }).version !== 1 ||
    typeof (parsed as { secrets?: unknown }).secrets !== "object" ||
    (parsed as { secrets: unknown }).secrets === null ||
    Array.isArray((parsed as { secrets: unknown }).secrets)
  ) {
    return { ok: false, code: ErrorCode.STORAGE_UNAVAILABLE, detail: "credentials vault schema invalid" };
  }
  const secrets: Record<string, ProviderSecret> = {};
  for (const [id, entry] of Object.entries((parsed as { secrets: Record<string, unknown> }).secrets)) {
    if (
      entry !== null &&
      typeof entry === "object" &&
      !Array.isArray(entry) &&
      typeof (entry as { apiKey?: unknown }).apiKey === "string"
    ) {
      secrets[id] = { apiKey: (entry as { apiKey: string }).apiKey };
    }
  }
  return { ok: true, value: { version: 1, secrets } };
}

/** Ensure credentials directory exists with restrictive permissions. */
export function ensureCredentialsDir(credentialsDir: string): VaultResult<void> {
  try {
    mkdirSync(credentialsDir, { recursive: true, mode: 0o700 });
    chmodSync(credentialsDir, 0o700);
    return { ok: true, value: undefined };
  } catch (err) {
    return {
      ok: false,
      code: ErrorCode.STORAGE_UNAVAILABLE,
      detail: `cannot create credentials dir: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export function readVault(vaultPath: string): VaultResult<VaultDoc> {
  if (!existsSync(vaultPath)) {
    return { ok: true, value: emptyVault() };
  }
  let raw: string;
  try {
    raw = readFileSync(vaultPath, "utf8");
  } catch (err) {
    return {
      ok: false,
      code: ErrorCode.STORAGE_UNAVAILABLE,
      detail: `unreadable vault: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  return parseVault(raw);
}

function writeVaultAtomic(vaultPath: string, doc: VaultDoc): VaultResult<void> {
  const dir = path.dirname(vaultPath);
  const ensured = ensureCredentialsDir(dir);
  if (!ensured.ok) return ensured;
  const tmp = `${vaultPath}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(doc)}\n`, { encoding: "utf8", mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, vaultPath);
    chmodSync(vaultPath, 0o600);
    return { ok: true, value: undefined };
  } catch (err) {
    return {
      ok: false,
      code: ErrorCode.STORAGE_UNAVAILABLE,
      detail: `failed to write vault: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export function putProviderSecret(
  vaultPath: string,
  providerId: string,
  secret: ProviderSecret,
): VaultResult<void> {
  const id = providerId.trim();
  if (!id) {
    return { ok: false, code: ErrorCode.VALIDATION, detail: "provider id required" };
  }
  if (typeof secret.apiKey !== "string" || secret.apiKey.length === 0) {
    return { ok: false, code: ErrorCode.VALIDATION, detail: "apiKey required" };
  }
  const current = readVault(vaultPath);
  if (!current.ok) return current;
  const next: VaultDoc = {
    version: 1,
    secrets: { ...current.value.secrets, [id]: { apiKey: secret.apiKey } },
  };
  return writeVaultAtomic(vaultPath, next);
}

export function getProviderSecret(vaultPath: string, providerId: string): VaultResult<ProviderSecret | null> {
  const current = readVault(vaultPath);
  if (!current.ok) return current;
  return { ok: true, value: current.value.secrets[providerId] ?? null };
}

export function deleteProviderSecret(vaultPath: string, providerId: string): VaultResult<void> {
  const current = readVault(vaultPath);
  if (!current.ok) return current;
  if (!(providerId in current.value.secrets)) {
    return { ok: true, value: undefined };
  }
  const secrets = { ...current.value.secrets };
  delete secrets[providerId];
  return writeVaultAtomic(vaultPath, { version: 1, secrets });
}

/** Redact any secret-looking substrings from a log/report line. Never log raw keys. */
export function redactSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) {
    if (!s || s.length < 4) continue;
    out = out.split(s).join("[REDACTED]");
  }
  return out;
}

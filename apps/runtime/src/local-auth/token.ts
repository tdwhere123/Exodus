import { randomBytes, timingSafeEqual } from "node:crypto";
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

export type LocalAuthDoc = {
  version: 1;
  /** Unguessable bearer token for loopback HTTP. */
  token: string;
  createdAt: string;
  rotatedAt: string;
};

export type LocalAuthResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: typeof ErrorCode.STORAGE_UNAVAILABLE | typeof ErrorCode.VALIDATION; detail: string };

const TOKEN_BYTES = 32;

export function generateLocalAuthToken(): string {
  return randomBytes(TOKEN_BYTES).toString("base64url");
}

function parseDoc(raw: string): LocalAuthResult<LocalAuthDoc> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, code: ErrorCode.STORAGE_UNAVAILABLE, detail: "local-auth.json is not valid JSON" };
  }
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    (parsed as { version?: unknown }).version !== 1 ||
    typeof (parsed as { token?: unknown }).token !== "string" ||
    ((parsed as { token: string }).token.length < 32) ||
    typeof (parsed as { createdAt?: unknown }).createdAt !== "string" ||
    typeof (parsed as { rotatedAt?: unknown }).rotatedAt !== "string"
  ) {
    return { ok: false, code: ErrorCode.STORAGE_UNAVAILABLE, detail: "local-auth.json schema invalid" };
  }
  const doc = parsed as LocalAuthDoc;
  return {
    ok: true,
    value: {
      version: 1,
      token: doc.token,
      createdAt: doc.createdAt,
      rotatedAt: doc.rotatedAt,
    },
  };
}

function writeDoc(filePath: string, doc: LocalAuthDoc): LocalAuthResult<LocalAuthDoc> {
  const dir = path.dirname(filePath);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch (err) {
    return {
      ok: false,
      code: ErrorCode.STORAGE_UNAVAILABLE,
      detail: `cannot ensure auth parent: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  const tmp = `${filePath}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(doc)}\n`, { encoding: "utf8", mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, filePath);
    chmodSync(filePath, 0o600);
    return { ok: true, value: doc };
  } catch (err) {
    return {
      ok: false,
      code: ErrorCode.STORAGE_UNAVAILABLE,
      detail: `failed to write local-auth: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export function readLocalAuth(filePath: string): LocalAuthResult<LocalAuthDoc | null> {
  if (!existsSync(filePath)) return { ok: true, value: null };
  try {
    return parseDoc(readFileSync(filePath, "utf8"));
  } catch (err) {
    return {
      ok: false,
      code: ErrorCode.STORAGE_UNAVAILABLE,
      detail: `unreadable local-auth: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/** Load existing token or mint a new one (cold-start channel for Desktop). */
export function ensureLocalAuth(filePath: string): LocalAuthResult<LocalAuthDoc> {
  const existing = readLocalAuth(filePath);
  if (!existing.ok) return existing;
  if (existing.value) return { ok: true, value: existing.value };
  const now = new Date().toISOString();
  return writeDoc(filePath, {
    version: 1,
    token: generateLocalAuthToken(),
    createdAt: now,
    rotatedAt: now,
  });
}

export function rotateLocalAuth(filePath: string): LocalAuthResult<LocalAuthDoc> {
  const existing = readLocalAuth(filePath);
  if (!existing.ok) return existing;
  const now = new Date().toISOString();
  const createdAt = existing.value?.createdAt ?? now;
  return writeDoc(filePath, {
    version: 1,
    token: generateLocalAuthToken(),
    createdAt,
    rotatedAt: now,
  });
}

/** Constant-time compare of bearer tokens. */
export function tokensEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

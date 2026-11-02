import type { IncomingMessage } from "node:http";
import { ErrorCode } from "@exodus/contracts";
import { tokensEqual } from "./token.js";

export type AuthCheckResult =
  | { ok: true }
  | { ok: false; status: number; code: string; detail: string };

const LOOPBACK_HOSTS = new Set([
  "127.0.0.1",
  "localhost",
  "[::1]",
  "::1",
]);

/** Allowed Origin values for Desktop / local tooling. Empty Origin is ok for non-browser clients. */
const DEFAULT_ALLOWED_ORIGINS = new Set([
  "null", // file:// / sandboxed
  "http://127.0.0.1",
  "http://localhost",
  "http://[::1]",
  "app://exodus",
  "exodus://app",
]);

function hostWithoutPort(hostHeader: string): string {
  const raw = hostHeader.trim().toLowerCase();
  if (raw.startsWith("[")) {
    const end = raw.indexOf("]");
    if (end > 0) return raw.slice(0, end + 1);
  }
  const colon = raw.lastIndexOf(":");
  if (colon > 0 && raw.indexOf(":") === colon) return raw.slice(0, colon);
  return raw;
}

/**
 * Reject non-loopback Host. Bind address is separately enforced at listen().
 */
export function checkHostHeader(req: IncomingMessage): AuthCheckResult {
  const host = req.headers.host;
  if (!host || typeof host !== "string") {
    return { ok: false, status: 400, code: ErrorCode.VALIDATION, detail: "missing Host header" };
  }
  const name = hostWithoutPort(host);
  if (!LOOPBACK_HOSTS.has(name)) {
    return { ok: false, status: 403, code: ErrorCode.FORBIDDEN, detail: "Host not allowed" };
  }
  return { ok: true };
}

export function checkOriginHeader(
  req: IncomingMessage,
  allowedOrigins: ReadonlySet<string> = DEFAULT_ALLOWED_ORIGINS,
): AuthCheckResult {
  const origin = req.headers.origin;
  if (origin === undefined) return { ok: true }; // non-browser / same-process
  if (typeof origin !== "string" || origin.length === 0) {
    return { ok: false, status: 403, code: ErrorCode.FORBIDDEN, detail: "invalid Origin" };
  }
  // Match exact or origin without trailing path; also allow http://127.0.0.1:<port>
  if (allowedOrigins.has(origin)) return { ok: true };
  try {
    const u = new URL(origin);
    const base = `${u.protocol}//${u.hostname}`;
    if (allowedOrigins.has(base) && LOOPBACK_HOSTS.has(u.hostname)) return { ok: true };
    if (allowedOrigins.has(origin.toLowerCase())) return { ok: true };
  } catch {
    return { ok: false, status: 403, code: ErrorCode.FORBIDDEN, detail: "invalid Origin" };
  }
  return { ok: false, status: 403, code: ErrorCode.FORBIDDEN, detail: "Origin not allowed" };
}

export function extractBearerToken(req: IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (!header || typeof header !== "string") return null;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m?.[1]?.trim() ? m[1].trim() : null;
}

/**
 * Full local API gate: Host + Origin + Bearer token.
 * Health endpoints may skip bearer via requireBearer=false.
 */
export function authorizeLocalRequest(
  req: IncomingMessage,
  expectedToken: string,
  opts: { requireBearer?: boolean } = {},
): AuthCheckResult {
  const host = checkHostHeader(req);
  if (!host.ok) return host;
  const origin = checkOriginHeader(req);
  if (!origin.ok) return origin;
  const requireBearer = opts.requireBearer !== false;
  if (!requireBearer) return { ok: true };
  const presented = extractBearerToken(req);
  if (!presented) {
    return { ok: false, status: 401, code: ErrorCode.UNAUTHORIZED, detail: "missing bearer token" };
  }
  if (!tokensEqual(presented, expectedToken)) {
    return { ok: false, status: 401, code: ErrorCode.UNAUTHORIZED, detail: "invalid bearer token" };
  }
  return { ok: true };
}

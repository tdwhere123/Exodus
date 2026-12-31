import { base64UrlToBytes, bytesToBase64Url } from "./hostKey.ts";

export const EXODUS_PAIRING_KEY_PREFIX = "exodus-pair-v1:";

export type UnifiedPairingMode = "client" | "peer";

export interface UnifiedPairingPayload {
  readonly v: 1;
  readonly mode: UnifiedPairingMode;
  readonly envId: string;
  readonly primaryUrl: string;
  readonly fallbackUrls?: ReadonlyArray<string> | undefined;
  readonly fp: string;
  readonly code: string;
  readonly label?: string | undefined;
  readonly exp?: string | undefined;
}

function normalizeHttpUrl(raw: string): string | null {
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    url.pathname = "/";
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

export function isExodusPairingKey(input: string): boolean {
  return input.trim().startsWith(EXODUS_PAIRING_KEY_PREFIX);
}

export function encodeExodusPairingKey(payload: UnifiedPairingPayload): string {
  const primaryUrl = normalizeHttpUrl(payload.primaryUrl);
  if (!primaryUrl) {
    throw new Error("Invalid primaryUrl in unified pairing payload.");
  }
  const seen = new Set<string>([primaryUrl]);
  const fallbackUrls: string[] = [];
  for (const candidate of payload.fallbackUrls ?? []) {
    const normalized = normalizeHttpUrl(candidate);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      fallbackUrls.push(normalized);
    }
  }
  const compact: Record<string, unknown> = {
    v: 1,
    mode: payload.mode,
    envId: payload.envId.trim(),
    primaryUrl,
    ...(fallbackUrls.length > 0 ? { fallbackUrls } : {}),
    fp: payload.fp.trim().toLowerCase(),
    code: payload.code.trim(),
    ...(payload.label?.trim() ? { label: payload.label.trim() } : {}),
    ...(payload.exp?.trim() ? { exp: payload.exp.trim() } : {}),
  };
  const bytes = new TextEncoder().encode(JSON.stringify(compact));
  return `${EXODUS_PAIRING_KEY_PREFIX}${bytesToBase64Url(bytes)}`;
}

export function decodeExodusPairingKey(input: string): UnifiedPairingPayload | null {
  const trimmed = input.trim();
  if (!trimmed.startsWith(EXODUS_PAIRING_KEY_PREFIX)) return null;
  const encoded = trimmed.slice(EXODUS_PAIRING_KEY_PREFIX.length);
  const bytes = base64UrlToBytes(encoded);
  if (!bytes) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const rec = parsed as Record<string, unknown>;
  if (rec.v !== 1) return null;
  if (rec.mode !== "client" && rec.mode !== "peer") return null;
  if (typeof rec.envId !== "string" || rec.envId.trim().length === 0) return null;
  if (typeof rec.primaryUrl !== "string") return null;
  const primaryUrl = normalizeHttpUrl(rec.primaryUrl);
  if (!primaryUrl) return null;
  if (typeof rec.fp !== "string" || !/^[a-f0-9]{64}$/i.test(rec.fp.trim())) return null;
  if (typeof rec.code !== "string" || rec.code.trim().length === 0) return null;

  const seen = new Set<string>([primaryUrl]);
  const fallbackUrls: string[] = [];
  if (Array.isArray(rec.fallbackUrls)) {
    for (const item of rec.fallbackUrls) {
      if (typeof item !== "string") continue;
      const normalized = normalizeHttpUrl(item);
      if (normalized && !seen.has(normalized)) {
        seen.add(normalized);
        fallbackUrls.push(normalized);
      }
    }
  }

  return {
    v: 1,
    mode: rec.mode,
    envId: rec.envId.trim(),
    primaryUrl,
    ...(fallbackUrls.length > 0 ? { fallbackUrls } : {}),
    fp: rec.fp.trim().toLowerCase(),
    code: rec.code.trim(),
    ...(typeof rec.label === "string" && rec.label.trim().length > 0
      ? { label: rec.label.trim() }
      : {}),
    ...(typeof rec.exp === "string" && rec.exp.trim().length > 0 ? { exp: rec.exp.trim() } : {}),
  };
}

const HOST_CHALLENGE_DOMAIN = "exodus-host-challenge-v1";

export function buildHostChallengeMessage(
  environmentId: string,
  nonce: string,
): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(`${HOST_CHALLENGE_DOMAIN}:${environmentId}:${nonce}`);
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> | null {
  if (!value || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const padded =
    value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const out = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

export function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

export function generateHostChallengeNonce(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

/** Computes lowercase SHA-256 hex fingerprint of an Ed25519 SPKI DER public key (base64url). */
export async function computeHostKeyFingerprint(
  publicKeyBase64Url: string,
): Promise<string | null> {
  const spki = base64UrlToBytes(publicKeyBase64Url);
  if (!spki || spki.byteLength === 0) return null;
  const digest = await crypto.subtle.digest("SHA-256", spki);
  return bytesToHex(new Uint8Array(digest));
}

export type HostChallengeVerificationResult =
  | { readonly ok: true; readonly fingerprint: string }
  | {
      readonly ok: false;
      readonly reason:
        | "environment_mismatch"
        | "nonce_mismatch"
        | "fingerprint_mismatch"
        | "invalid_key"
        | "invalid_signature";
    };

/**
 * Silently verifies a host's Ed25519 challenge signature and public key fingerprint.
 * Uses Web Crypto API so it works identically across Node, Electron, Web, and Mobile WebView.
 */
export async function verifyHostChallengeSignature(input: {
  readonly expectedEnvironmentId?: string | undefined;
  readonly expectedFingerprint?: string | undefined;
  readonly expectedNonce: string;
  readonly environmentId: string;
  readonly nonce: string;
  readonly publicKey: string;
  readonly fingerprint: string;
  readonly signature: string;
}): Promise<HostChallengeVerificationResult> {
  if (
    input.expectedEnvironmentId !== undefined &&
    input.environmentId !== input.expectedEnvironmentId
  ) {
    return { ok: false, reason: "environment_mismatch" };
  }
  if (input.nonce !== input.expectedNonce) {
    return { ok: false, reason: "nonce_mismatch" };
  }
  const spki = base64UrlToBytes(input.publicKey);
  const sig = base64UrlToBytes(input.signature);
  if (!spki || spki.byteLength === 0) {
    return { ok: false, reason: "invalid_key" };
  }
  if (!sig || sig.byteLength === 0) {
    return { ok: false, reason: "invalid_signature" };
  }

  const computedFingerprint = await computeHostKeyFingerprint(input.publicKey);
  if (!computedFingerprint || computedFingerprint !== input.fingerprint.toLowerCase()) {
    return { ok: false, reason: "fingerprint_mismatch" };
  }
  if (
    input.expectedFingerprint !== undefined &&
    computedFingerprint !== input.expectedFingerprint.toLowerCase()
  ) {
    return { ok: false, reason: "fingerprint_mismatch" };
  }

  try {
    const key = await crypto.subtle.importKey("spki", spki, { name: "Ed25519" }, false, ["verify"]);
    const message = buildHostChallengeMessage(input.environmentId, input.nonce);
    const valid = await crypto.subtle.verify("Ed25519", key, sig, message);
    return valid
      ? { ok: true, fingerprint: computedFingerprint }
      : { ok: false, reason: "invalid_signature" };
  } catch {
    return { ok: false, reason: "invalid_key" };
  }
}

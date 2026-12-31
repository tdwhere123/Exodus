import {
  AuthOrchestrationOperateScope,
  pairingPermissions,
  type AuthGrantScopes,
  type AuthPairingCredentialResult,
} from "@exodus/contracts/access";
import {
  encodeExodusPairingKey,
  type UnifiedPairingMode,
} from "@exodus/shared/remote";
import * as DateTime from "effect/DateTime";

export interface PairingLinkItem {
  readonly id: string;
  readonly label: string | undefined;
  readonly permissions: readonly string[] | undefined;
  readonly expiresAt: string;
  readonly connectRequest: boolean;
}

export function pairingInput(label: string, operate: boolean) {
  const name = label.trim();
  return {
    ...(name ? { label: name } : {}),
    ...(operate ? { scopes: [...pairingPermissions(), AuthOrchestrationOperateScope] } : {}),
  };
}

export interface UnifiedPairingContext {
  readonly environmentId?: string | null | undefined;
  readonly hostKeyFingerprint?: string | null | undefined;
  readonly hostLabel?: string | null | undefined;
  readonly fallbackUrls?: readonly string[] | undefined;
  readonly mode?: UnifiedPairingMode | undefined;
}

export function verifiedPairingCredential(
  expected: AuthGrantScopes,
  receipt: AuthPairingCredentialResult,
  hostAddress?: string | null,
  context?: UnifiedPairingContext,
) {
  const { permissions, credential, expiresAt } = receipt;
  if (
    !permissions ||
    permissions.length !== expected.length ||
    !expected.every((scope) => permissions.includes(scope)) ||
    receipt.purpose ||
    receipt.access
  )
    return null;
  const host = hostAddress?.trim();
  const expiresAtMs = DateTime.toEpochMillis(expiresAt);
  const httpHost = host && /^https?:\/\//i.test(host) ? host.replace(/\/+$/u, "") : null;
  const pairingUrl = httpHost
    ? `${httpHost}/pair#token=${encodeURIComponent(credential)}`
    : null;
  const envId = context?.environmentId?.trim();
  const fp = context?.hostKeyFingerprint?.trim();
  const mode: UnifiedPairingMode = context?.mode ?? "client";
  const unifiedKey =
    httpHost && envId && fp
      ? encodeExodusPairingKey({
          v: 1,
          mode,
          envId,
          primaryUrl: httpHost,
          ...(context?.fallbackUrls?.length ? { fallbackUrls: context.fallbackUrls } : {}),
          fp,
          code: credential,
          ...(context?.hostLabel?.trim() ? { label: context.hostLabel.trim() } : {}),
          exp: new Date(expiresAtMs).toISOString(),
        })
      : null;

  return {
    credential,
    expiresAt: new Date(expiresAtMs).toLocaleString(),
    expiresAtMs,
    pairingUrl,
    unifiedKey,
    mode,
  };
}

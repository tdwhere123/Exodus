import {
  AuthOrchestrationOperateScope,
  pairingPermissions,
  type AuthGrantScopes,
  type AuthPairingCredentialResult,
} from "@exodus/contracts/access";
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

export function verifiedPairingCredential(
  expected: AuthGrantScopes,
  receipt: AuthPairingCredentialResult,
  hostAddress?: string | null,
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
  return {
    credential,
    expiresAt: new Date(DateTime.toEpochMillis(expiresAt)).toLocaleString(),
    pairingUrl:
      host && /^https?:\/\//i.test(host)
        ? `${host.replace(/\/+$/u, "")}/pair#token=${encodeURIComponent(credential)}`
        : null,
  };
}

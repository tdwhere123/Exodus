import {
  PAIRING_CODE_ALPHABET,
  PAIRING_CODE_LENGTH,
  parseMcpApprovalCode,
  type AuthEnvironmentScope,
  type ServerAuthBootstrapMethod,
} from "@exodus/contracts/access";
import * as DateTime from "effect/DateTime";

import type * as AuthPairingLinks from "./AuthPairingLinks.ts";

export interface ConsumedBootstrapGrant {
  readonly method: ServerAuthBootstrapMethod;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  readonly subject: string;
  readonly label?: string;
  readonly proofKeyThumbprint?: string;
  readonly expiresAt: DateTime.DateTime;
}

export interface StoredSeededGrant extends ConsumedBootstrapGrant {
  readonly remainingUses: number | "unbounded";
}

export interface ConsumeGrantInput {
  readonly proofKeyThumbprint?: string;
  readonly requestedScopes?: ReadonlyArray<AuthEnvironmentScope>;
  /** All scopes must be granted; requestedScopes only requires an overlap for OAuth. */
  readonly requiredScopes?: ReadonlyArray<AuthEnvironmentScope>;
  readonly allowedSubject?: string;
}

export type SeededConsumeOutcome =
  | { readonly _tag: "success"; readonly grant: ConsumedBootstrapGrant }
  | {
      readonly _tag: "error";
      readonly reason: "not-found" | "expired" | "proof-key-mismatch" | "scope-not-granted";
    };

export type FailedLinkConsumeReason =
  | { readonly _tag: "unknown" }
  | { readonly _tag: "unavailable" }
  | { readonly _tag: "expired" }
  | { readonly _tag: "proof-key-mismatch" }
  | { readonly _tag: "scope-not-granted" }
  | { readonly _tag: "connect-approval-pending"; readonly pairingLinkId: string };

const PAIRING_TOKEN_PATTERN = new RegExp(
  `^[${PAIRING_CODE_ALPHABET}]{${PAIRING_CODE_LENGTH}}$`,
  "i",
);

/**
 * Only credentials in the issued pairing-code formats are case-insensitive.
 * People type codes in groups such as XXXX-XXXX-XXXX.
 */
export const normalizePairingCredential = (credential: string): string => {
  const compactCredential = credential.replace(/[\s-]/g, "");
  return PAIRING_TOKEN_PATTERN.test(compactCredential)
    ? compactCredential.toUpperCase()
    : (parseMcpApprovalCode(credential)?.code ?? credential);
};

const satisfiesRequestedScopes = (
  granted: ReadonlyArray<AuthEnvironmentScope>,
  input: ConsumeGrantInput | undefined,
): boolean =>
  (input?.requestedScopes === undefined ||
    input.requestedScopes.some((scope) => granted.includes(scope))) &&
  (input?.requiredScopes === undefined ||
    input.requiredScopes.every((scope) => granted.includes(scope)));

export const toBootstrapGrant = (
  source: Pick<ConsumedBootstrapGrant, "method" | "scopes" | "subject" | "expiresAt"> & {
    readonly label?: string | null;
    readonly proofKeyThumbprint?: string | null;
  },
): ConsumedBootstrapGrant => ({
  method: source.method,
  scopes: source.scopes,
  subject: source.subject,
  ...(source.label ? { label: source.label } : {}),
  ...(source.proofKeyThumbprint ? { proofKeyThumbprint: source.proofKeyThumbprint } : {}),
  expiresAt: source.expiresAt,
});

export const applySeededGrantConsume = (
  current: Map<string, StoredSeededGrant>,
  credential: string,
  now: DateTime.Utc,
  input: ConsumeGrantInput | undefined,
): readonly [SeededConsumeOutcome, Map<string, StoredSeededGrant>] => {
  const grant = current.get(credential);
  if (!grant) {
    return [{ _tag: "error", reason: "not-found" }, current];
  }
  const next = new Map(current);
  if (DateTime.isGreaterThanOrEqualTo(now, grant.expiresAt)) {
    next.delete(credential);
    return [{ _tag: "error", reason: "expired" }, next];
  }
  if (grant.proofKeyThumbprint && grant.proofKeyThumbprint !== input?.proofKeyThumbprint) {
    return [{ _tag: "error", reason: "proof-key-mismatch" }, next];
  }
  if (!satisfiesRequestedScopes(grant.scopes, input)) {
    return [{ _tag: "error", reason: "scope-not-granted" }, current];
  }
  const remainingUses = grant.remainingUses;
  if (typeof remainingUses === "number") {
    if (remainingUses <= 1) {
      next.delete(credential);
    } else {
      next.set(credential, { ...grant, remainingUses: remainingUses - 1 });
    }
  }
  return [{ _tag: "success", grant: toBootstrapGrant(grant) }, next];
};

export const classifyFailedPairingLinkConsume = (
  link: AuthPairingLinks.AuthPairingLinkRecord,
  now: DateTime.Utc,
  input: ConsumeGrantInput | undefined,
): FailedLinkConsumeReason => {
  if (link.revokedAt !== null) return { _tag: "unavailable" };
  if (link.consumedAt !== null) return { _tag: "unknown" };
  if (DateTime.isGreaterThanOrEqualTo(now, link.expiresAt)) return { _tag: "expired" };
  if (link.proofKeyThumbprint !== null && link.proofKeyThumbprint !== input?.proofKeyThumbprint) {
    return { _tag: "proof-key-mismatch" };
  }
  if (!satisfiesRequestedScopes(link.scopes, input)) return { _tag: "scope-not-granted" };
  if (link.requiresConnectApproval === 1 && link.connectApproved === 0) {
    return { _tag: "connect-approval-pending", pairingLinkId: link.id };
  }
  return { _tag: "unavailable" };
};

import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AuthEnvironmentScope,
} from "@exodus/contracts/access";

const VERIFIED_HUMAN_PRINCIPAL_BRAND: unique symbol = Symbol.for(
  "@exodus/server/exodus/authorization/VerifiedHumanPrincipal",
);

export interface VerifiedHumanPrincipal {
  readonly [VERIFIED_HUMAN_PRINCIPAL_BRAND]: true;
  readonly kind: "verified_human";
  readonly sessionId: string;
  readonly subject: string;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
}

interface HumanSessionInput {
  readonly sessionId: string;
  readonly subject: string;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
}

const hasHumanReadSessionFields = (
  candidate: Partial<HumanSessionInput>,
): candidate is HumanSessionInput =>
  typeof candidate.sessionId === "string" &&
  candidate.sessionId.trim().length > 0 &&
  typeof candidate.subject === "string" &&
  candidate.subject.trim().length > 0 &&
  Array.isArray(candidate.scopes) &&
  candidate.scopes.includes(AuthOrchestrationReadScope);

const hasHumanOperateSessionFields = (
  candidate: Partial<HumanSessionInput>,
): candidate is HumanSessionInput =>
  hasHumanReadSessionFields(candidate) && candidate.scopes.includes(AuthOrchestrationOperateScope);

const buildVerifiedHumanPrincipal = (session: HumanSessionInput): VerifiedHumanPrincipal => ({
  [VERIFIED_HUMAN_PRINCIPAL_BRAND]: true,
  kind: "verified_human",
  sessionId: session.sessionId,
  subject: session.subject,
  scopes: [...session.scopes],
});

/** Brands a verified human WebSocket/RPC session for read-authorized source access. */
export function verifyHumanReadPrincipal(
  session: HumanSessionInput | undefined,
): VerifiedHumanPrincipal | undefined {
  if (session === undefined || !hasHumanReadSessionFields(session)) {
    return undefined;
  }
  return buildVerifiedHumanPrincipal(session);
}

/** Brands a verified human WebSocket/RPC session with operate scope for human command dispatch. */
export function verifyHumanOperatePrincipal(
  session: HumanSessionInput | undefined,
): VerifiedHumanPrincipal | undefined {
  if (session === undefined || !hasHumanOperateSessionFields(session)) {
    return undefined;
  }
  return buildVerifiedHumanPrincipal(session);
}

export function isVerifiedHumanPrincipal(value: unknown): value is VerifiedHumanPrincipal {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<VerifiedHumanPrincipal>;
  return (
    candidate[VERIFIED_HUMAN_PRINCIPAL_BRAND] === true &&
    candidate.kind === "verified_human" &&
    hasHumanReadSessionFields(candidate)
  );
}

export function isVerifiedHumanOperatePrincipal(value: unknown): value is VerifiedHumanPrincipal {
  return isVerifiedHumanPrincipal(value) && value.scopes.includes(AuthOrchestrationOperateScope);
}

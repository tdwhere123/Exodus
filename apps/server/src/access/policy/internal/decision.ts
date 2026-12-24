export type PolicyDecision<TReason extends string = string> =
  | { readonly effect: "allow" }
  | { readonly effect: "deny"; readonly reason: TReason };

export const allowDecision = (): PolicyDecision<never> => ({ effect: "allow" });

export const denyDecision = <TReason extends string>(reason: TReason): PolicyDecision<TReason> => ({
  effect: "deny",
  reason,
});

export const isAllowedDecision = <TReason extends string>(
  decision: PolicyDecision<TReason>,
): decision is { readonly effect: "allow" } => decision.effect === "allow";

export const isDeniedDecision = <TReason extends string>(
  decision: PolicyDecision<TReason>,
): decision is { readonly effect: "deny"; readonly reason: TReason } => decision.effect === "deny";

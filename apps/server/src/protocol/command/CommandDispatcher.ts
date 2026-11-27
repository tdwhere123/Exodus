import type { AuthEnvironmentScope } from "@exodus/contracts/access";
import type {
  CommandEnvelope,
  CommandError,
  CommandReceipt,
  ExodusCommandTag,
} from "@exodus/contracts/protocol/command";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

export const VERIFIED_HUMAN_PRINCIPAL_BRAND: unique symbol = Symbol.for(
  "@exodus/server/exodus/authorization/VerifiedHumanPrincipal",
);

export interface VerifiedHumanPrincipal {
  readonly [VERIFIED_HUMAN_PRINCIPAL_BRAND]: true;
  readonly kind: "verified_human";
  readonly sessionId: string;
  readonly subject: string;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
}

export interface CommandDispatchFn {
  <K extends ExodusCommandTag>(
    envelope: CommandEnvelope<K>,
    callOptions?: { readonly principal?: VerifiedHumanPrincipal },
  ): Effect.Effect<CommandReceipt<K>, CommandError>;
}

export class CommandDispatcher extends Context.Service<
  CommandDispatcher,
  { readonly dispatch: CommandDispatchFn }
>()("@exodus/server/protocol/command/CommandDispatcher") {}

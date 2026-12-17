import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { CommandEnvelope, type ExodusCommandTag } from "@exodus/contracts/protocol/command";
import { EXODUS_WS_METHODS } from "@exodus/contracts/protocol/rpc";
import { RequestId } from "@exodus/contracts/protocol/identity";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../../host/connection/supervisor/registry.ts";
import { requestGuarded } from "../../transport/rpc/client.ts";
import type { RpcSession } from "../../transport/rpc/session.ts";
import { createEnvironmentRpcCommand } from "../../transport/rpc/runtime.ts";

export function createExodusDispatchCommand<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return createEnvironmentRpcCommand(runtime, {
    label: "environment-data:exodus:dispatch",
    tag: EXODUS_WS_METHODS.dispatchCommand,
    execute: ({
      maySend,
      ...envelope
    }: CommandEnvelope & {
      readonly maySend?: ((session: RpcSession) => boolean) | undefined;
    }) => requestGuarded(EXODUS_WS_METHODS.dispatchCommand, envelope, maySend),
  });
}

const decodeEnvelope = Schema.decodeUnknownSync(CommandEnvelope);
const decodeRequestId = Schema.decodeSync(RequestId);

export const newRequestId = Effect.fn("exodus.newRequestId")(function* () {
  const random = yield* SecureRandom.SecureRandom;
  return decodeRequestId(yield* random.uuidV4());
});

export type CommandEnvelopeInput<K extends ExodusCommandTag = ExodusCommandTag> = Extract<
  typeof CommandEnvelope.Encoded,
  { readonly command: K }
>;

export function makeCommandEnvelope<K extends ExodusCommandTag>(
  input: CommandEnvelopeInput<K>,
): CommandEnvelope<K>;
export function makeCommandEnvelope(input: {
  readonly requestId: string;
  readonly expectedVersion?: number | null;
  readonly command: string;
  readonly payload: unknown;
}): CommandEnvelope;
export function makeCommandEnvelope(input: unknown): CommandEnvelope {
  return decodeEnvelope(input);
}

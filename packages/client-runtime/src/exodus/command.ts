import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { CommandEnvelope, EXODUS_WS_METHODS, RequestId } from "@t3tools/contracts/exodus";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand } from "../state/runtime.ts";

export function createExodusDispatchCommand<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return createEnvironmentRpcCommand(runtime, {
    label: "environment-data:exodus:dispatch",
    tag: EXODUS_WS_METHODS.dispatchCommand,
  });
}

const decodeEnvelope = Schema.decodeUnknownSync(CommandEnvelope);
const decodeRequestId = Schema.decodeSync(RequestId);

export const newRequestId = Effect.fn("exodus.newRequestId")(function* () {
  const random = yield* SecureRandom.SecureRandom;
  return decodeRequestId(yield* random.uuidV4());
});

export function makeCommandEnvelope(input: {
  readonly requestId: string;
  readonly expectedVersion?: number | null;
  readonly command: string;
  readonly payload: CommandEnvelope["payload"];
}): CommandEnvelope {
  return decodeEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
    command: input.command,
    payload: input.payload,
  });
}

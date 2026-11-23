import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { CommandEnvelope, RequestId } from "@t3tools/contracts/exodus";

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

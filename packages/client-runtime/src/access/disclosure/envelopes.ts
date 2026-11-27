import type {
  BotId,
  ObservationRuleId,
  ObservationSubscriptionId,
  Revision,
  SourceDisclosureId,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import {
  GrantSourceDisclosureCommand,
  GrantSourceDisclosurePayload,
  RevokeSourceDisclosureCommand,
  RevokeSourceDisclosurePayload,
} from "@exodus/contracts/automation";
import type { ObservationInstant } from "@exodus/contracts/observation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import * as Schema from "effect/Schema";

import { makeCommandEnvelope } from "../../protocol/command/command.ts";

const decodeGrantDisclosurePayload = Schema.decodeUnknownSync(GrantSourceDisclosurePayload, {
  onExcessProperty: "error",
});
const decodeRevokeDisclosurePayload = Schema.decodeUnknownSync(RevokeSourceDisclosurePayload, {
  onExcessProperty: "error",
});
const encodeGrantDisclosurePayload = Schema.encodeSync(GrantSourceDisclosurePayload);
const encodeRevokeDisclosurePayload = Schema.encodeSync(RevokeSourceDisclosurePayload);

export const makeGrantSourceDisclosureEnvelope = (input: {
  readonly requestId: string;
  readonly disclosureId?: SourceDisclosureId;
  readonly targetBotId: BotId;
  readonly ruleId?: ObservationRuleId | null;
  readonly sourceId?: SourceId | null;
  readonly sourceRevision?: Revision | null;
  readonly subscriptionId?: ObservationSubscriptionId | null;
  readonly expiresAt?: ObservationInstant | null;
}): CommandEnvelope<typeof GrantSourceDisclosureCommand> => {
  const decoded = decodeGrantDisclosurePayload({
    ...(input.disclosureId === undefined ? {} : { disclosureId: input.disclosureId }),
    targetBotId: input.targetBotId,
    ...(input.ruleId === undefined ? {} : { ruleId: input.ruleId }),
    ...(input.sourceId === undefined ? {} : { sourceId: input.sourceId }),
    ...(input.sourceRevision === undefined ? {} : { sourceRevision: input.sourceRevision }),
    ...(input.subscriptionId === undefined ? {} : { subscriptionId: input.subscriptionId }),
    ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
  });
  return makeCommandEnvelope({
    requestId: input.requestId,
    command: GrantSourceDisclosureCommand,
    payload: encodeGrantDisclosurePayload(decoded),
  });
};

export const makeRevokeSourceDisclosureEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion: Revision;
  readonly disclosureId: SourceDisclosureId;
}): CommandEnvelope<typeof RevokeSourceDisclosureCommand> => {
  const decoded = decodeRevokeDisclosurePayload({
    disclosureId: input.disclosureId,
  });
  return makeCommandEnvelope<typeof RevokeSourceDisclosureCommand>({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion,
    command: RevokeSourceDisclosureCommand,
    payload: encodeRevokeDisclosurePayload(decoded),
  });
};

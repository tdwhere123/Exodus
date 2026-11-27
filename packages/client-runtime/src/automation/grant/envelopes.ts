import type {
  ProjectId,
  AutomationGrantId,
  BotId,
  Revision,
} from "@exodus/contracts/protocol/identity";
import {
  AutomationPutGrantCommand,
  AutomationRevokeGrantCommand,
  PutAutomationGrantPayload,
  RevokeAutomationGrantPayload,
  type AutomationGrantCeiling,
} from "@exodus/contracts/automation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import * as Schema from "effect/Schema";

import { makeCommandEnvelope } from "../../protocol/command/command.ts";

const decodePutGrantPayload = Schema.decodeUnknownSync(PutAutomationGrantPayload, {
  onExcessProperty: "error",
});
const decodeRevokeGrantPayload = Schema.decodeUnknownSync(RevokeAutomationGrantPayload, {
  onExcessProperty: "error",
});
const encodePutGrantPayload = Schema.encodeSync(PutAutomationGrantPayload);
const encodeRevokeGrantPayload = Schema.encodeSync(RevokeAutomationGrantPayload);

export const makePutAutomationGrantEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion?: Revision | null;
  readonly grantId: AutomationGrantId;
  readonly botId: BotId;
  readonly projectId: ProjectId | null;
  readonly ceiling: AutomationGrantCeiling;
}): CommandEnvelope<typeof AutomationPutGrantCommand> => {
  const decoded = decodePutGrantPayload({
    grantId: input.grantId,
    botId: input.botId,
    projectId: input.projectId,
    ceiling: input.ceiling,
  });
  return makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
    command: AutomationPutGrantCommand,
    payload: encodePutGrantPayload(decoded),
  });
};

export const makeRevokeAutomationGrantEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion: Revision;
  readonly grantId: AutomationGrantId;
  readonly botId: BotId;
  readonly projectId: ProjectId | null;
  readonly ceiling?: AutomationGrantCeiling;
}): CommandEnvelope<typeof AutomationRevokeGrantCommand> => {
  const decoded = decodeRevokeGrantPayload({
    grantId: input.grantId,
    botId: input.botId,
    projectId: input.projectId,
    ...(input.ceiling === undefined ? {} : { ceiling: input.ceiling }),
  });
  return makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion,
    command: AutomationRevokeGrantCommand,
    payload: encodeRevokeGrantPayload(decoded),
  });
};

import {
  ApproveProjectGrantRequestCommand,
  ApproveProjectGrantRequestPayload,
  GrantBotProjectCommand,
  RejectProjectGrantRequestCommand,
  RejectProjectGrantRequestPayload,
  RevokeBotProjectCommand,
  type BotProjectGrantPayload,
} from "@exodus/contracts/access";
import type { EntityVersion, ProjectGrantRequestId } from "@exodus/contracts/protocol/identity";
import * as Schema from "effect/Schema";

import { makeCommandEnvelope } from "../../protocol/command/command.ts";

const encodeApproveProjectGrantRequestPayload = Schema.encodeSync(
  ApproveProjectGrantRequestPayload,
);
const encodeRejectProjectGrantRequestPayload = Schema.encodeSync(RejectProjectGrantRequestPayload);

export const makeGrantBotProjectEnvelope = ({
  requestId,
  expectedVersion,
  botId,
  projectId,
  reason,
  access,
}: BotProjectGrantPayload & {
  readonly requestId: string;
  readonly expectedVersion: number | null;
}) =>
  makeCommandEnvelope<typeof GrantBotProjectCommand>({
    requestId,
    expectedVersion,
    command: GrantBotProjectCommand,
    payload: { botId, projectId, reason, ...(access ? { access } : {}) },
  });

export const makeRevokeBotProjectEnvelope = ({
  requestId,
  expectedVersion,
  botId,
  projectId,
  reason,
}: BotProjectGrantPayload & {
  readonly requestId: string;
  readonly expectedVersion: number | null;
}) =>
  makeCommandEnvelope<typeof RevokeBotProjectCommand>({
    requestId,
    expectedVersion,
    command: RevokeBotProjectCommand,
    payload: { botId, projectId, reason },
  });

export const makeApproveProjectGrantRequestEnvelope = (input: {
  readonly access?: "read" | "work";
  readonly requestId: string;
  readonly once?: boolean;
  readonly grantRequestId: ProjectGrantRequestId;
  readonly expectedVersion: EntityVersion;
}) =>
  makeCommandEnvelope<typeof ApproveProjectGrantRequestCommand>({
    requestId: input.requestId,
    command: ApproveProjectGrantRequestCommand,
    payload: encodeApproveProjectGrantRequestPayload({
      ...(input.once ? { once: true as const } : {}),
      ...(input.access ? { access: input.access } : {}),
      requestId: input.grantRequestId,
      expectedVersion: input.expectedVersion,
    }),
  });

export const makeRejectProjectGrantRequestEnvelope = (input: {
  readonly requestId: string;
  readonly grantRequestId: ProjectGrantRequestId;
  readonly expectedVersion: EntityVersion;
  readonly reason?: string | null;
}) =>
  makeCommandEnvelope<typeof RejectProjectGrantRequestCommand>({
    requestId: input.requestId,
    command: RejectProjectGrantRequestCommand,
    payload: encodeRejectProjectGrantRequestPayload({
      requestId: input.grantRequestId,
      expectedVersion: input.expectedVersion,
      ...(input.reason === undefined ? {} : { reason: input.reason }),
    }),
  });

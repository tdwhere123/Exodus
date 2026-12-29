import type { CommandEnvelope, CommandReceipt } from "@exodus/contracts/protocol/command";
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

function readProjectGrantDecisionReceipt(
  raw: unknown,
  envelope: CommandEnvelope,
): CommandReceipt | null {
  const value =
    typeof raw === "object" &&
    raw !== null &&
    "_tag" in raw &&
    raw._tag === "Success" &&
    "value" in raw
      ? raw.value
      : raw;
  if (typeof value !== "object" || value === null) return null;
  if (
    "receiptId" in value &&
    typeof value.receiptId === "string" &&
    "requestId" in value &&
    value.requestId === envelope.requestId &&
    "command" in value &&
    value.command === envelope.command &&
    "outcome" in value &&
    typeof value.outcome === "object" &&
    value.outcome !== null &&
    "kind" in value.outcome &&
    (value.outcome.kind === "success" || value.outcome.kind === "error")
  ) {
    return value as CommandReceipt;
  }
  return null;
}

export async function receiveProjectGrantDecision(
  dispatch: (envelope: CommandEnvelope) => Promise<unknown>,
  envelope: CommandEnvelope,
) {
  try {
    const raw = await dispatch(envelope);
    return { raw, receipt: readProjectGrantDecisionReceipt(raw, envelope) };
  } catch {
    return { raw: undefined, receipt: null };
  }
}

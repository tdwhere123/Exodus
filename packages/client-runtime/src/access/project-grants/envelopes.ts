import {
  GrantBotProjectCommand,
  RevokeBotProjectCommand,
  type BotProjectGrantPayload,
} from "@exodus/contracts/access";

import { makeCommandEnvelope } from "../../protocol/command/command.ts";

export const makeGrantBotProjectEnvelope = ({
  requestId, expectedVersion, botId, projectId, reason,
}: BotProjectGrantPayload & {
  readonly requestId: string;
  readonly expectedVersion: number | null;
}) =>
  makeCommandEnvelope<typeof GrantBotProjectCommand>({
    requestId,
    expectedVersion,
    command: GrantBotProjectCommand,
    payload: { botId, projectId, reason },
  });

export const makeRevokeBotProjectEnvelope = ({
  requestId, expectedVersion, botId, projectId, reason,
}: BotProjectGrantPayload & {
  readonly requestId: string;
  readonly expectedVersion: number;
}) =>
  makeCommandEnvelope<typeof RevokeBotProjectCommand>({
    requestId,
    expectedVersion,
    command: RevokeBotProjectCommand,
    payload: { botId, projectId, reason },
  });

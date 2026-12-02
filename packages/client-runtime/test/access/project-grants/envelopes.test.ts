import {
  ApproveProjectGrantRequestCommand,
  RejectProjectGrantRequestCommand,
} from "@exodus/contracts/access";
import {
  BotId,
  EntityVersion,
  ProjectGrantRequestId,
  ProjectId,
} from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "vite-plus/test";

import {
  makeApproveProjectGrantRequestEnvelope,
  makeGrantBotProjectEnvelope,
  makeRejectProjectGrantRequestEnvelope,
  makeRevokeBotProjectEnvelope,
} from "../../../src/access/project-grants/envelopes.ts";

describe("project grant request command envelopes", () => {
  it("builds typed approval and rejection envelopes", () => {
    const grantRequestId = ProjectGrantRequestId.make("grant-req-1");
    const expectedVersion = EntityVersion.make(2);

    expect(
      makeApproveProjectGrantRequestEnvelope({
        requestId: "req-approve-1",
        grantRequestId,
        expectedVersion,
      }),
    ).toEqual({
      requestId: "req-approve-1",
      command: ApproveProjectGrantRequestCommand,
      payload: {
        requestId: grantRequestId,
        expectedVersion,
      },
    });

    expect(
      makeRejectProjectGrantRequestEnvelope({
        requestId: "req-reject-1",
        grantRequestId,
        expectedVersion,
        reason: "Project access denied",
      }),
    ).toEqual({
      requestId: "req-reject-1",
      command: RejectProjectGrantRequestCommand,
      payload: {
        requestId: grantRequestId,
        expectedVersion,
        reason: "Project access denied",
      },
    });
  });
});

it("builds grant and revoke envelopes with their distinct revision preconditions", () => {
  const requestId = "project-grant";
  const payload = {
    botId: BotId.make("bot-1"),
    projectId: ProjectId.make("project-1"),
    reason: "Work",
  };
  expect(makeGrantBotProjectEnvelope({ requestId, ...payload, expectedVersion: null })).toEqual({
    requestId,
    command: "bot.project.grant",
    expectedVersion: null,
    payload,
  });
  expect(makeRevokeBotProjectEnvelope({ requestId, ...payload, expectedVersion: 3 })).toEqual({
    requestId,
    command: "bot.project.revoke",
    expectedVersion: 3,
    payload,
  });
  expect(() =>
    makeRevokeBotProjectEnvelope({ requestId, ...payload, expectedVersion: 0 }),
  ).toThrow();
});

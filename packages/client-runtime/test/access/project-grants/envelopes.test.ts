import {
  ApproveProjectGrantRequestCommand,
  RejectProjectGrantRequestCommand,
} from "@exodus/contracts/access";
import { EntityVersion, ProjectGrantRequestId } from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "vite-plus/test";

import {
  makeApproveProjectGrantRequestEnvelope,
  makeRejectProjectGrantRequestEnvelope,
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

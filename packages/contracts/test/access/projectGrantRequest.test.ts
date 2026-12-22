import { assert, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  ApproveProjectGrantRequestCommand,
  ApproveProjectGrantRequestPayload,
  ProjectGrantRequest,
  ProjectGrantRequestCommand,
  ProjectGrantRequestUserCommands,
  RejectProjectGrantRequestCommand,
  RejectProjectGrantRequestPayload,
} from "../../src/access/index.ts";
import { CommandEnvelope } from "../../src/protocol/command/index.ts";

const now = "2026-11-28T00:00:00.000Z";
const decodeRequest = Schema.decodeUnknownSync(ProjectGrantRequest);
const encodeRequest = Schema.encodeSync(ProjectGrantRequest);
const decodeEnvelope = Schema.decodeUnknownSync(CommandEnvelope);
const decodeApprovePayload = Schema.decodeSync(ApproveProjectGrantRequestPayload);
const decodeRejectPayload = Schema.decodeSync(RejectProjectGrantRequestPayload);
const isProjectGrantRequestCommand = Schema.is(ProjectGrantRequestCommand);

it("enforces ProjectGrantRequest invariants for worker dispatch and main project switch", () => {
  const workerPending = decodeRequest({
    requestId: "grant-req-1",
    targetKind: "worker_dispatch",
    botId: "bot-1",
    projectId: "project-1",
    conversationId: "conv-1",
    workItemId: "work-1",
    status: "pending",
    reason: null,
    decidedAt: null,
    version: 1,
    createdAt: now,
    updatedAt: now,
  });
  assert.deepStrictEqual(encodeRequest(workerPending), workerPending);

  const mainApproved = decodeRequest({
    requestId: "grant-req-2",
    targetKind: "main_project_switch",
    botId: "bot-1",
    projectId: "project-2",
    conversationId: "conv-2",
    workItemId: null,
    status: "approved",
    reason: "Approved main conversation project switch",
    decidedAt: now,
    version: 2,
    createdAt: now,
    updatedAt: now,
  });
  assert.equal(mainApproved.targetKind, "main_project_switch");

  assert.throws(() => decodeRequest({ ...workerPending, workItemId: null }));
  assert.throws(() => decodeRequest({ ...mainApproved, workItemId: "work-unexpected" }));
  assert.throws(() => decodeRequest({ ...workerPending, decidedAt: now }));
  assert.throws(() => decodeRequest({ ...mainApproved, decidedAt: null }));

  const directoryPending = decodeRequest({
    requestId: "grant-req-3",
    targetKind: "project_access",
    botId: "bot-1",
    projectId: null,
    requestedWorkspaceRoot: "/work/new-folder",
    requestedAccess: "read",
    conversationId: "conv-3",
    workItemId: null,
    status: "pending",
    reason: "Inspect brainstorm notes",
    decidedAt: null,
    version: 1,
    createdAt: now,
    updatedAt: now,
  });
  assert.equal(directoryPending.projectId, null);
  assert.equal(directoryPending.requestedWorkspaceRoot, "/work/new-folder");
  assert.throws(() =>
    decodeRequest({ ...directoryPending, projectId: null, requestedWorkspaceRoot: null }),
  );
  assert.throws(() =>
    decodeRequest({ ...mainApproved, projectId: null, requestedWorkspaceRoot: "/work/x" }),
  );
});

it("registers project-grant approval and rejection commands in CommandEnvelope", () => {
  assert.deepStrictEqual(ProjectGrantRequestUserCommands, [
    ApproveProjectGrantRequestCommand,
    RejectProjectGrantRequestCommand,
  ]);
  const approvePayload = decodeApprovePayload({
    requestId: "grant-req-1",
    expectedVersion: 1,
  });
  const rejectPayload = decodeRejectPayload({
    requestId: "grant-req-1",
    expectedVersion: 1,
    reason: "Access denied by user",
  });

  const approveEnvelope = decodeEnvelope({
    requestId: "req-grant-approve",
    command: ApproveProjectGrantRequestCommand,
    payload: approvePayload,
  });
  const rejectEnvelope = decodeEnvelope({
    requestId: "req-grant-reject",
    command: RejectProjectGrantRequestCommand,
    payload: rejectPayload,
  });

  assert.isTrue(isProjectGrantRequestCommand(approveEnvelope));
  assert.isTrue(isProjectGrantRequestCommand(rejectEnvelope));
});

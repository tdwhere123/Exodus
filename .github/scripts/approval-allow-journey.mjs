// Positive counterpart to the Deny journey. Only one relative synthetic file
// in a new, normally granted disposable project is in scope.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeSqlite from "node:sqlite";
import * as NodeTimersPromises from "node:timers/promises";

import {
  approvalRequests,
  approvedWrite,
  beginRoomFileApproval,
  matchingFileApprovals,
} from "./approval-journey.mjs";
import { room, roomSurface } from "./room-journey.mjs";

const knownBaselineRevision = "55cd7c2338dc5c1262577af35d12abca95f93ed5";

function verifyHumanApprovalAudit({ arm, productRevision, before, after }) {
  // The old Pi bridge sent the correct response, then re-emitted its original
  // command request plus terminal status/time. The old projection lost both
  // audit fields. Do not accept missing, partial, or incorrect metadata elsewhere.
  const receipts = [before, after];
  if (
    arm === "baseline" &&
    productRevision === knownBaselineRevision &&
    receipts.every(
      ({ kind, status, decision, actor }) =>
        kind === "command" && status === "resolved" && decision === null && actor === null,
    )
  ) {
    return "known_legacy_gap";
  }
  for (const receipt of receipts) {
    NodeAssert.equal(receipt.status, "resolved");
    NodeAssert.equal(receipt.decision, "accept");
    NodeAssert.equal(receipt.actor, "user");
  }
  return "human_accept";
}

function responseEffects(databasePath, request) {
  const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
  try {
    return db
      .prepare(
        `SELECT effect_id AS id, status, outcome_code AS outcome, attempt_count AS attempts,
          json_extract(payload_json, '$.decision') AS decision
        FROM orchestration_v2_effect_outbox
        WHERE thread_id = ? AND effect_type = 'runtime-request.respond'
          AND json_extract(payload_json, '$.requestId') = ?
        ORDER BY effect_id`,
      )
      .all(request.thread, request.id);
  } finally {
    db.close();
  }
}

function approvedFile(workspace, marker) {
  // Reveal any extra entries, including dotfiles, and refuse to follow a marker symlink.
  NodeAssert.deepEqual(NodeFS.readdirSync(workspace).sort(), [approvedWrite.fileName]);
  const stat = NodeFS.lstatSync(marker, { bigint: true });
  NodeAssert.ok(stat.isFile());
  NodeAssert.deepEqual(NodeFS.readFileSync(marker), Buffer.from(approvedWrite.fileContents));
  return { device: stat.dev, inode: stat.ino, mtime: stat.mtimeNs, ctime: stat.ctimeNs };
}

function verifyModelWrite(endpoint) {
  NodeAssert.equal(endpoint.requestCount, 2);
  const followup = endpoint.requests[1];
  NodeAssert.equal(followup.method, "POST");
  NodeAssert.equal(followup.url, "/v1/chat/completions");
  NodeAssert.equal(followup.body.model, room.invitee.model);
  const toolResults = followup.body.messages.filter(({ role }) => role === "tool");
  NodeAssert.equal(toolResults.length, 1);
  NodeAssert.equal(toolResults[0].tool_call_id, approvedWrite.toolCallId);
  NodeAssert.ok(
    JSON.stringify(toolResults[0].content).includes(
      `Successfully wrote to ${approvedWrite.fileName}`,
    ),
  );
}

function resolvedEvidence(databasePath, workspace, request) {
  const matching = matchingFileApprovals(approvalRequests(databasePath, workspace));
  NodeAssert.equal(matching.length, 1);
  const [receipt] = matching;
  NodeAssert.equal(receipt.id, request.id);
  NodeAssert.equal(receipt.thread, request.thread);
  NodeAssert.equal(receipt.status, "resolved");
  const effects = responseEffects(databasePath, request);
  NodeAssert.equal(effects.length, 1);
  const [effect] = effects;
  NodeAssert.equal(effect.decision, "accept");
  return { receipt, effect };
}

async function waitForResolvedEvidence(databasePath, workspace, request, timeLimit) {
  const deadline = Date.now() + timeLimit;
  do {
    const evidence = resolvedEvidence(databasePath, workspace, request);
    if (evidence.effect.status === "succeeded") {
      NodeAssert.equal(evidence.effect.outcome, "succeeded");
      NodeAssert.equal(evidence.effect.attempts, 1);
      return evidence;
    }
    NodeAssert.ok(["pending", "running"].includes(evidence.effect.status));
    await NodeTimersPromises.setTimeout(100);
  } while (Date.now() < deadline);
  throw new Error("Approval response effect did not settle");
}

export async function exerciseAllowedApproval(input) {
  const {
    databasePath,
    endpoint,
    markStage,
    openPairedWindow,
    restartHost,
    timeLimit,
    prompt,
    reply,
  } = input;
  const { context, workspace, marker, requestCard, answer, delivery, pending } =
    await beginRoomFileApproval({ ...input, write: approvedWrite });
  NodeAssert.deepEqual(NodeFS.readdirSync(workspace), []);
  NodeAssert.deepEqual(responseEffects(databasePath, pending[0]), []);

  markStage("approval-allow");
  await requestCard.getByRole("button", { name: "Approve", exact: true }).click();
  await answer.waitFor();
  await requestCard.waitFor({ state: "hidden" });
  await delivery
    .locator('[data-slot="room-delivery-status"][data-target-status="completed"]')
    .waitFor();
  NodeAssert.equal(await answer.count(), 1);
  markStage("approval-allowed-model-and-file");
  verifyModelWrite(endpoint);
  const beforeFile = approvedFile(workspace, marker);
  markStage("approval-allowed-persisted-effect");
  const before = await waitForResolvedEvidence(databasePath, workspace, pending[0], timeLimit);

  markStage("approval-allowed-restart-and-open");
  await context.close();
  const { page } = await openPairedWindow(await restartHost());
  const contact = page
    .locator('[data-relation="contacts-rail"]')
    .locator('[data-relation="contact-row"]')
    .filter({ has: page.getByText(room.name, { exact: true }) });
  await contact.click();
  const reopened = roomSurface(page, prompt, reply);
  await reopened.user.waitFor();
  await reopened.answer.waitFor();
  await reopened.delivery
    .locator('[data-slot="room-delivery-status"][data-target-status="completed"]')
    .waitFor();
  await page.locator('[data-slot="room-approval"]').waitFor({ state: "hidden" });
  for (const row of [reopened.user, reopened.answer, reopened.delivery]) {
    NodeAssert.equal(await row.count(), 1);
  }
  markStage("approval-allowed-no-replay");
  verifyModelWrite(endpoint);
  NodeAssert.deepEqual(approvedFile(workspace, marker), beforeFile);
  const after = resolvedEvidence(databasePath, workspace, pending[0]);
  NodeAssert.deepEqual(after, before);
  console.log(
    "Room approval executed exactly one persisted response effect and one file write; no replay after restart.",
  );

  markStage("approval-allowed-durable-human-actor");
  const audit = verifyHumanApprovalAudit({
    arm: input.arm,
    productRevision: input.productRevision,
    before: before.receipt,
    after: after.receipt,
  });
  if (audit === "known_legacy_gap") {
    console.warn(
      "KNOWN BASELINE GAP: Room Approve took effect and did not replay, but both human audit fields were absent before and after restart.",
    );
    return;
  }
  console.log("PASS: Room Approve retained a resolved accept by a human after Host restart.");
}

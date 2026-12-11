// A real Pi file-change approval, denied by the signed-in browser user. Use only a new
// empty project under this run's disposable home, registered and granted in ordinary Settings.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { createTestRoom, fillRoomMention, room, roomSurface } from "./room-journey.mjs";

const deniedWrite = {
  toolCallId: "journey-deny-first-party-write",
  fileName: "approval-journey-do-not-create.txt",
  fileContents: "Synthetic approval comparison marker",
};
export const approvedWrite = {
  toolCallId: "journey-allow-first-party-write",
  fileName: "approval-journey-create-once.txt",
  fileContents: "Synthetic approval comparison marker: approved by the user.\n",
};
const projectName = "approval-journey-project";
const knownBaselineRevision = "55cd7c2338dc5c1262577af35d12abca95f93ed5";

export function approvalWorkspace(temp) {
  return NodePath.join(NodeFS.realpathSync(temp), projectName);
}

export function approvalModelReplies(reply, write = deniedWrite) {
  return [
    {
      chunks: [
        {
          toolCalls: [
            {
              id: write.toolCallId,
              name: "write",
              arguments: { path: write.fileName, content: write.fileContents },
            },
          ],
        },
      ],
    },
    { chunks: [{ text: reply }] },
  ];
}

export function approvalRequests(databasePath, workspace) {
  const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
  try {
    // Older Pi records a native confirmation as a generic command request. The
    // actual user-facing approval item carries its file-change subtype on both revisions.
    return db
      .prepare(
        `SELECT request.runtime_request_id AS id, request.thread_id AS thread, request.kind, request.status,
       json_extract(request.payload_json, '$.responseCapability.type') AS capability,
       json_extract(request.payload_json, '$.decision') AS decision,
       json_extract(request.payload_json, '$.answeredBy.kind') AS actor,
       binding.cwd = ? AS workspaceMatches,
       room_row.project_id IS NOT NULL AND room_row.project_id = binding.project_id AS projectMatches,
       grant_row.status AS grantStatus,
       (
         SELECT json_extract(item.payload_json, '$.requestKind')
         FROM orchestration_v2_projection_turn_items AS item
         WHERE item.thread_id = request.thread_id AND item.type = 'approval_request'
           AND json_extract(item.payload_json, '$.requestId') = request.runtime_request_id
         ORDER BY item.ordinal DESC LIMIT 1
       ) AS itemKind
       FROM orchestration_v2_projection_runtime_requests AS request
       JOIN exodus_execution_bindings AS binding ON binding.thread_id = request.thread_id
       JOIN exodus_rooms AS room_row ON room_row.conversation_id = binding.conversation_id
       LEFT JOIN exodus_bot_project_grants AS grant_row
         ON grant_row.bot_id = binding.bot_id AND grant_row.project_id = binding.project_id
       WHERE room_row.name = ? AND binding.bot_id = ? AND binding.kind = 'room_member'
       ORDER BY request.created_at`,
      )
      .all(workspace, room.name, room.invitee.id);
  } finally {
    db.close();
  }
}

export function matchingFileApprovals(requests) {
  return requests.filter(
    (request) =>
      request.workspaceMatches === 1 &&
      request.projectMatches === 1 &&
      request.grantStatus === "active" &&
      (request.kind === "command" || request.kind === "file-change") &&
      request.itemKind === "file-change",
  );
}

const knownRequestKinds = [
  "command",
  "file-read",
  "file-change",
  "mcp-elicitation",
  "permission",
  "dynamic_tool_call",
  "user_input",
  "auth_refresh",
];
const knownStatuses = ["pending", "resolved", "cancelled", "expired"];
const knownDecisions = ["accept", "acceptForSession", "decline", "cancel"];
const safeValue = (value, allowed) =>
  value == null ? "missing" : allowed.includes(value) ? value : "other";

export function approvalEvidenceCounts(databasePath, workspace, write = deniedWrite) {
  const requests = approvalRequests(databasePath, workspace);
  const matching = matchingFileApprovals(requests);
  return {
    matchingRequests: matching.length,
    pending: matching.filter((request) => request.status === "pending").length,
    resolvedDeclines: matching.filter(
      (request) => request.status === "resolved" && request.decision === "decline",
    ).length,
    markerExists: NodeFS.existsSync(NodePath.join(workspace, write.fileName)),
    ...(requests.length === 0
      ? {}
      : {
          roomRuntimeRequests: requests.length,
          statusCounts: Object.fromEntries(
            [...knownStatuses, "other"].map((status) => [
              status,
              requests.filter((request) => safeValue(request.status, knownStatuses) === status)
                .length,
            ]),
          ),
          // Never print request/room/thread ids, paths, or payloads. Limit per-row evidence and
          // categorize everything by the public contract, including missing audit fields.
          runtime: requests.slice(0, 12).map((request) => ({
            kind: safeValue(request.kind, knownRequestKinds),
            itemKind: safeValue(request.itemKind, knownRequestKinds),
            status: safeValue(request.status, knownStatuses),
            capability: safeValue(request.capability, ["live", "message", "not_resumable"]),
            decision: safeValue(request.decision, knownDecisions),
            actor: safeValue(request.actor, ["user", "bot"]),
            grant: safeValue(request.grantStatus, ["active", "revoked"]),
            projectMatches: request.projectMatches === 1,
            workspaceMatches: request.workspaceMatches === 1,
          })),
        }),
  };
}

async function registerProjectThroughSettings(page, workspace, markStage) {
  markStage("approval-project-settings");
  await page.getByTestId("shell-cluster-settings").click();
  await page.locator('[data-slot="settings-nav-item"][data-section="projects"]').click();
  await page.getByRole("button", { name: "Add folder", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Add project folder" });
  await dialog.getByRole("textbox", { name: "Project folder path" }).fill(workspace);
  await dialog.getByRole("button", { name: "Add folder", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });

  markStage("approval-project-grant");
  const project = page.locator('[data-slot="project-folder-item"]').filter({
    has: page.getByText(workspace, { exact: true }),
  });
  await project.locator('[data-slot="project-folder-expand"]').click();
  const grant = project.getByRole("switch", {
    name: `Grant ${room.invitee.name} access to ${projectName}`,
    exact: true,
  });
  await grant.click();
  await project.locator('[role="switch"][aria-checked="true"]').waitFor();
  await page.getByRole("button", { name: "Back to workspace", exact: true }).click();
}

export async function beginRoomFileApproval({
  initialLink,
  openPairedWindow,
  markStage,
  temp,
  databasePath,
  coordinator,
  prompt,
  reply,
  endpoint,
  write,
}) {
  const { fileName } = write;
  // The test never obtains tool access to an actual project or gives Pi an absolute tool path.
  const workspace = approvalWorkspace(temp);
  NodeFS.mkdirSync(workspace, { mode: 0o700 });
  const marker = NodePath.join(workspace, fileName);
  const { context, page } = await openPairedWindow(initialLink);
  await registerProjectThroughSettings(page, workspace, markStage);
  markStage("approval-room-with-project");
  await createTestRoom(page, coordinator, projectName);
  const { surface, user, answer, delivery } = roomSurface(page, prompt, reply);
  await fillRoomMention(page, surface, prompt);

  markStage("approval-send");
  await surface.locator('[data-slot="composer-send-button"]').click();
  await user.waitFor();
  markStage("approval-pending-card");
  const requestCard = page.locator(
    `[data-slot="room-pending-approvals"][aria-label="${room.invitee.name}"] [data-slot="room-approval"]`,
  );
  await requestCard.getByText("Allow write?", { exact: true }).waitFor();
  await requestCard.filter({ hasText: fileName }).waitFor();
  await delivery
    .locator('[data-slot="room-delivery-status"][data-target-status="awaiting_approval"]')
    .waitFor();
  markStage("approval-pending-model");
  NodeAssert.equal(endpoint.requestCount, 1);
  const request = endpoint.requests[0];
  NodeAssert.equal(request.method, "POST");
  NodeAssert.equal(request.url, "/v1/chat/completions");
  NodeAssert.equal(request.body.model, room.invitee.model);
  NodeAssert.ok(
    request.body.messages.some(
      ({ role, content }) => role === "user" && JSON.stringify(content).includes(prompt),
    ),
  );
  NodeAssert.ok(request.body.tools.some(({ function: fn }) => fn?.name === "write"));
  markStage("approval-pending-ledger");
  const pending = matchingFileApprovals(approvalRequests(databasePath, workspace));
  NodeAssert.equal(pending.length, 1);
  NodeAssert.equal(pending[0].status, "pending");
  NodeAssert.equal(pending[0].capability, "live");
  NodeAssert.equal(pending[0].grantStatus, "active");
  NodeAssert.equal(NodeFS.existsSync(marker), false);
  NodeAssert.equal(await answer.count(), 0);

  return { context, workspace, marker, requestCard, answer, delivery, pending };
}

export async function exerciseDeniedApproval(input) {
  const { markStage, databasePath, endpoint, arm, productRevision } = input;
  const { workspace, marker, requestCard, answer, delivery, pending } = await beginRoomFileApproval(
    { ...input, write: deniedWrite },
  );

  markStage("approval-deny");
  await requestCard.getByRole("button", { name: "Deny", exact: true }).click();
  await answer.waitFor();
  await requestCard.waitFor({ state: "hidden" });
  markStage("approval-denial-room-status");
  await delivery
    .locator('[data-slot="room-delivery-status"][data-target-status="completed"]')
    .waitFor();
  NodeAssert.equal(await answer.count(), 1);

  markStage("approval-denial-model-result");
  NodeAssert.equal(NodeFS.existsSync(marker), false);
  NodeAssert.equal(endpoint.requestCount, 2);
  const followup = endpoint.requests[1];
  NodeAssert.equal(followup.method, "POST");
  NodeAssert.equal(followup.url, "/v1/chat/completions");
  NodeAssert.equal(followup.body.model, room.invitee.model);
  NodeAssert.ok(
    followup.body.messages.some(
      ({ role, tool_call_id, content }) =>
        role === "tool" &&
        tool_call_id === deniedWrite.toolCallId &&
        JSON.stringify(content).includes("write was declined in Exodus."),
    ),
  );
  console.log(
    "Room denial took effect: file absent, Pi received its refusal, and the Room finished.",
  );

  markStage("approval-denial-durable-receipt");
  const decided = matchingFileApprovals(approvalRequests(databasePath, workspace));
  NodeAssert.equal(decided.length, 1);
  NodeAssert.equal(decided[0].id, pending[0].id);
  NodeAssert.equal(decided[0].status, "resolved");
  if (
    arm === "baseline" &&
    productRevision === knownBaselineRevision &&
    decided[0].kind === "command" &&
    decided[0].decision === null &&
    decided[0].actor === null
  ) {
    // 48703814009: this exact pre-change revision lost both fields after a real, effective denial.
    console.warn(
      "KNOWN BASELINE GAP: denial took effect, but the resolved approval lost both durable decision and actor.",
    );
    return;
  }
  NodeAssert.equal(decided[0].decision, "decline");
  NodeAssert.equal(decided[0].actor, "user");
  console.log("PASS: Room Deny preserved a resolved decline with a human actor.");
}

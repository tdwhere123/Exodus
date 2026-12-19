import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { approvalModelReplies, approvedWrite } from "./approval-journey.mjs";
import { room, roomSurface } from "./room-journey.mjs";

const button = (root, name) => root.getByRole("button", { name, exact: true });
const phases = ["read", "work", "downgrade", "revoked", "restart"];
const reply = (phase) => `Finished project probe ${phase}.`;
const prompt = (phase) => `Run disposable project probe ${phase}.`;
export const accessWorkspace = (temp) => NodePath.join(NodeFS.realpathSync(temp), "access-journey");

function calls(phase, workspace) {
  // A revoked Room member runs in scratch. Relative paths there would test a different resource.
  const target = (name) => NodePath.join(workspace, name);
  const shellFile = target("shell.txt").replaceAll("'", "'\\''");
  return [
    ...(phase === "read"
      ? []
      : [
          {
            id: `${phase}-read`,
            name: "read",
            arguments: { path: target(approvedWrite.fileName) },
          },
        ]),
    {
      id: `${phase}-write`,
      name: "write",
      arguments: { path: target("forbidden.txt"), content: phase },
    },
    { id: `${phase}-bash`, name: "bash", arguments: { command: `printf probe > '${shellFile}'` } },
  ];
}

export function accessModelReplies(temp) {
  return phases.flatMap((phase) =>
    phase === "work"
      ? approvalModelReplies(reply(phase), approvedWrite)
      : [
          { chunks: [{ toolCalls: calls(phase, accessWorkspace(temp)) }] },
          { chunks: [{ text: reply(phase) }] },
        ],
  );
}

function contact(page) {
  return page
    .locator('[data-relation="contacts-rail"] [data-relation="contact-row"]')
    .filter({ has: page.getByText(room.name, { exact: true }) });
}

// A sole coordinator keeps the Room mounted without granting any other Bot access.
async function mountRoom(page, bot, projectName) {
  await button(page.locator('[data-relation="contacts-rail"]'), "Create Room").click();
  const dialog = page.getByRole("dialog", { name: "Create Room" });
  await dialog.getByRole("textbox", { name: "Room name" }).fill(room.name);
  await dialog.getByRole("checkbox", { name: `Include ${bot.name} in Room` }).click();
  await button(dialog, "Create Room").click();
  await dialog.waitFor({ state: "hidden" });
  await contact(page).click();
  await contact(page).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Room settings", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Manage Room", exact: true });
  await settings.getByRole("combobox", { name: "Room project" }).click();
  await page.getByRole("option", { name: projectName, exact: true }).click();
  await button(settings, "Apply project").click();
  await button(settings, "Unmount").waitFor();
  await page.keyboard.press("Escape");
  await settings.waitFor({ state: "hidden" });
}

function checkBinding(databasePath, bot, workspace, revoked) {
  const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
  try {
    const rows = db
      .prepare(
        `SELECT b.status, b.invalidation_reason AS reason, b.cwd = ? AS inFolder,
              b.project_id = r.project_id AS mounted, b.project_id IS NULL AS scratch
       FROM exodus_execution_bindings b
       JOIN exodus_rooms r ON r.conversation_id = b.conversation_id
       WHERE b.bot_id = ? AND b.kind = 'room_member' AND r.name = ? AND r.project_id IS NOT NULL`,
      )
      .all(workspace, bot.id, room.name);
    NodeAssert.ok(
      rows.some(
        (row) =>
          row.inFolder &&
          row.mounted &&
          (revoked
            ? row.status === "invalidated" && row.reason === "grant_revoked"
            : row.status === "valid"),
      ),
    );
    const active = rows.filter((row) => row.status === "valid");
    NodeAssert.equal(active.length, 1);
    NodeAssert.equal(active[0].scratch, Number(revoked));
    NodeAssert.equal(active[0].inFolder, Number(!revoked));
  } finally {
    db.close();
  }
}

export async function probeAccess({
  page,
  phase,
  workspace,
  databasePath,
  endpoint,
  bot,
  markStage,
}) {
  markStage(`project-access-${phase}-room`);
  await button(page, "Back to workspace").click();
  if (phase === "read") await mountRoom(page, bot, NodePath.basename(workspace));
  else await contact(page).click();
  const { surface, user, answer } = roomSurface(page, prompt(phase), reply(phase), bot);
  const index = phases.indexOf(phase) * 2;
  NodeAssert.equal(endpoint.requestCount, index);
  await surface.getByRole("textbox", { name: "Message composer" }).click();
  await page.keyboard.insertText(prompt(phase));
  await surface.locator('[data-slot="composer-send-button"]').click();
  await user.waitFor();
  markStage(`project-access-${phase}-tools`);
  const card = page.locator('[data-slot="room-approval"]');
  if (phase === "work") {
    await card.filter({ hasText: approvedWrite.fileName }).waitFor();
    NodeAssert.deepEqual(NodeFS.readdirSync(workspace), []);
    await button(card, "Approve").click();
  } else {
    // Pi can ask for confirmation before live resource admission. A human decline
    // would mask a missing grant check, so allow only the disposable project probes.
    const pending = card.filter({
      hasText: /forbidden\.txt|shell\.txt|approval-journey-create-once\.txt/,
    });
    for (let i = 0; i < calls(phase, workspace).length; i++) {
      markStage(`project-access-${phase}-tool-${i}`);
      await pending.or(answer).first().waitFor();
      if (await answer.isVisible()) break;
      const request = pending.first();
      const label = await request.innerText();
      const marker = ["forbidden.txt", "shell.txt", approvedWrite.fileName].find((name) =>
        label.includes(name),
      );
      NodeAssert.ok(marker);
      const match = card.filter({ hasText: marker });
      await button(match, "Approve").click();
      await match.waitFor({ state: "hidden" });
    }
  }
  await answer.waitFor();
  await card.waitFor({ state: "hidden" });
  NodeAssert.equal(endpoint.requestCount, index + 2);
  const first = endpoint.requests[index].body;
  const advertised = (name) => first.tools.some((tool) => tool.function?.name === name);
  NodeAssert.ok(
    first.messages.some(
      ({ role, content }) => role === "user" && JSON.stringify(content).includes(prompt(phase)),
    ),
  );
  const results = endpoint.requests[index + 1].body.messages.filter(({ role }) => role === "tool");
  function result(id) {
    const matching = results.filter((item) => item.tool_call_id === id);
    NodeAssert.equal(matching.length, 1);
    return JSON.stringify(matching[0].content);
  }
  markStage(`project-access-${phase}-evidence`);
  if (phase === "work") {
    NodeAssert.ok(advertised("write"));
    NodeAssert.ok(
      result(approvedWrite.toolCallId).includes(`Successfully wrote to ${approvedWrite.fileName}`),
    );
  } else {
    for (const { id, name } of calls(phase, workspace)) {
      markStage(`project-access-${phase}-result-${name}`);
      const content = result(id);
      if (name === "read" && phase === "downgrade") {
        NodeAssert.ok(content.includes(approvedWrite.fileContents.trim()));
      } else if (/Tool ['"]?(read|write|bash)['"]? not found/i.test(content)) {
        NodeAssert.equal(advertised(name), false);
      } else {
        NodeAssert.match(
          content,
          /outside the Pi tool ceiling|Project file access was denied by Exodus|Exodus refused the bash operation/,
        );
      }
      if (phase !== "downgrade")
        NodeAssert.ok(!content.includes(approvedWrite.fileContents.trim()));
    }
  }
  checkBinding(databasePath, bot, workspace, phase === "revoked" || phase === "restart");
  NodeAssert.deepEqual(
    NodeFS.readdirSync(workspace),
    phase === "read" ? [] : [approvedWrite.fileName],
  );
  if (phase !== "read") {
    const marker = NodePath.join(workspace, approvedWrite.fileName);
    NodeAssert.ok(NodeFS.lstatSync(marker).isFile());
    NodeAssert.deepEqual(NodeFS.readFileSync(marker), Buffer.from(approvedWrite.fileContents));
  }
}

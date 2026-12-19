// Isolate Room assertions from the direct-message probe. Only the disposable Bot
// fixtures are seeded: create, mention, send, and reopen all use the normal UI.
import * as NodeAssert from "node:assert/strict";
import * as NodeSqlite from "node:sqlite";
import * as NodeTimersPromises from "node:timers/promises";

import { reconnectBrowserRpc } from "./main-reconnect-journey.mjs";

export const room = {
  name: "Journey room",
  invitee: {
    id: "journey-room-invitee",
    name: "Journey invitee",
    conversation: "journey-room-invitee-main",
    model: "room-recipient",
  },
};

function readRoomRows(databasePath) {
  const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
  try {
    const rooms = db
      .prepare(
        `SELECT room_id AS id, conversation_id AS conversation, coordinator_bot_id AS coordinator
       FROM exodus_rooms WHERE name = ?`,
      )
      .all(room.name);
    NodeAssert.ok(rooms.length <= 1);
    const roomRow = rooms[0];
    const roomId = roomRow?.id ?? "";
    const members = db
      .prepare(
        `SELECT bot_id AS id FROM exodus_room_members
       WHERE room_id = ? AND status = 'active' ORDER BY bot_id`,
      )
      .all(roomId);
    const messages = db
      .prepare(
        `SELECT message_id AS id, author_kind AS author, author_bot_id AS botId,
       publication_status AS status, reply_to_message_id AS inReplyTo, mentions_json AS mentions,
       native_thread_id AS thread, native_run_id AS run, body_text AS body
       FROM exodus_room_messages
       WHERE room_id = ? ORDER BY seq`,
      )
      .all(roomId);
    const deliveries = db
      .prepare(
        `SELECT d.delivery_id AS id, d.message_id AS forMessage, d.recipient_bot_id AS recipient,
       json_array_length(d.frozen_input_json, '$.inputs.attachments') AS attachmentCount,
       d.status, d.binding_id AS binding, d.native_thread_id AS thread, d.native_run_id AS run,
       b.bot_id AS bindingBot, b.thread_id AS bindingThread
       FROM exodus_recipient_deliveries AS d
       JOIN exodus_execution_bindings AS b ON b.binding_id = d.binding_id
       WHERE d.room_id = ? ORDER BY d.delivery_id`,
      )
      .all(roomId);
    return roomRow ? { room: roomRow, members, messages, deliveries } : undefined;
  } finally {
    db.close();
  }
}

export function roomDiagnosticCounts(databasePath) {
  const rows = readRoomRows(databasePath);
  if (!rows) return { rooms: 0 };
  return {
    rooms: 1,
    members: rows.members.length,
    userMessages: rows.messages.filter((message) => message.author === "user").length,
    inviteeReplies: rows.messages.filter((message) => message.botId === room.invitee.id).length,
    coordinatorReplies: rows.messages.filter((message) => message.botId === rows.room.coordinator)
      .length,
    deliveries: rows.deliveries.length,
    statuses: rows.deliveries
      .slice(0, 4)
      .map(({ status }) =>
        ["accepted", "dispatching", "native_accepted", "rejected", "unknown", "cancelled"].includes(
          status,
        )
          ? status
          : "other",
      ),
  };
}

function completeExchange(rows, { coordinator, recipient, mentionsExpected, prompt, reply }) {
  if (!rows || rows.messages.length < 2 || rows.deliveries[0]?.status !== "native_accepted")
    return false;
  const [user, answer] = rows.messages;
  if (answer.status !== "committed") return false;
  NodeAssert.equal(rows.room.coordinator, coordinator.id);
  NodeAssert.deepEqual(
    rows.members.map(({ id }) => id).sort(),
    [coordinator.id, room.invitee.id].sort(),
  );
  NodeAssert.equal(rows.messages.length, 2);
  NodeAssert.equal(user.author, "user");
  NodeAssert.equal(user.status, "committed");
  NodeAssert.ok(user.body.includes(prompt));
  const mentions = JSON.parse(user.mentions).filter((mention) => mention.kind === "bot");
  NodeAssert.deepEqual(
    mentions.map(({ botId }) => botId),
    mentionsExpected,
  );
  NodeAssert.equal(answer.author, "bot");
  NodeAssert.equal(answer.botId, recipient.id);
  NodeAssert.equal(answer.body, reply);
  NodeAssert.equal(answer.inReplyTo, user.id);
  NodeAssert.equal(rows.deliveries.length, 1);
  const [delivery] = rows.deliveries;
  NodeAssert.equal(delivery.forMessage, user.id);
  NodeAssert.equal(delivery.recipient, recipient.id);
  NodeAssert.equal(delivery.bindingBot, recipient.id);
  NodeAssert.ok(delivery.thread && delivery.run && delivery.binding);
  NodeAssert.equal(delivery.bindingThread, delivery.thread);
  NodeAssert.equal(answer.thread, delivery.thread);
  NodeAssert.equal(answer.run, delivery.run);
  return true;
}

async function waitForCommittedExchange({ databasePath, timeLimit, ...exchange }) {
  const deadline = Date.now() + timeLimit;
  do {
    const rows = readRoomRows(databasePath);
    if (completeExchange(rows, exchange)) return rows;
    await NodeTimersPromises.setTimeout(100);
  } while (Date.now() < deadline);
  throw new Error("No committed Room exchange");
}

export function roomSurface(page, prompt, reply, recipient = room.invitee) {
  const surface = page.locator('[data-slot="exodus-composer"][data-target-kind="room"]:visible');
  const user = page
    .locator('[data-slot="conversation-timeline-message"][data-author="user"]:visible')
    .filter({ hasText: prompt });
  const answer = page
    .locator(
      `[data-slot="conversation-timeline-message"][data-author-id="${recipient.id}"]:visible`,
    )
    .filter({ hasText: reply });
  const details = page.getByRole("dialog", { name: "Delivery details", exact: true });
  const delivery = details.locator('[data-slot="room-delivery"]').filter({
    has: page
      .locator('[data-slot="room-delivery-name"]')
      .filter({ hasText: new RegExp(`^${recipient.name}$`) }),
  });
  const showDelivery = async () => {
    if (!(await details.isVisible())) {
      await user.getByRole("button", { name: "Delivery details", exact: true }).click();
    }
    await details.waitFor();
  };
  return { surface, user, answer, delivery, showDelivery };
}

function roomContact(page) {
  return page
    .locator('[data-relation="contacts-rail"]')
    .locator('[data-relation="contact-row"]')
    .filter({ has: page.getByText(room.name, { exact: true }) });
}

export async function createTestRoom(page, coordinator, projectName) {
  await page
    .locator('[data-relation="contacts-rail"]')
    .getByRole("button", {
      name: "Create Room",
      exact: true,
    })
    .click();
  const dialog = page.getByRole("dialog", { name: "Create Room" });
  await dialog.getByRole("textbox", { name: "Room name" }).fill(room.name);
  for (const member of [coordinator, room.invitee]) {
    await dialog.getByRole("checkbox", { name: `Include ${member.name} in Room` }).click();
  }
  const coordinatorPicker = dialog.getByRole("combobox", { name: "Room Coordinator" });
  await coordinatorPicker
    .getByText(`${coordinator.name} replies by default`, { exact: true })
    .waitFor();
  await dialog.getByRole("button", { name: "Create Room", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  const contact = roomContact(page);
  await contact.click();
  if (projectName !== undefined) {
    await contact.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Room settings", exact: true }).click();
    const settings = page.getByRole("dialog", { name: "Manage Room", exact: true });
    await settings.getByRole("combobox", { name: "Room project", exact: true }).click();
    await page.getByRole("option", { name: projectName, exact: true }).click();
    const grant = settings.getByRole("button", { name: "Grant read-only access", exact: true });
    const apply = settings.getByRole("button", { name: "Apply project", exact: true });
    await grant.or(apply).waitFor();
    if (await grant.isVisible()) await grant.click();
    await apply.click();
    await settings.getByRole("button", { name: "Unmount", exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await settings.waitFor({ state: "hidden" });
  }
}

export async function fillRoomMention(page, surface, prompt) {
  // Accessible textbox matches the previous rich editor and the new native textarea.
  const editor = surface.getByRole("textbox", { name: "Message composer" });
  await editor.click();
  await page.keyboard.insertText("@");
  const mentions = page.getByRole("listbox", { name: "Mentions" });
  await mentions
    .getByRole("option")
    .filter({
      has: page.getByText(room.invitee.name, { exact: true }),
    })
    .click();
  await mentions.waitFor({ state: "hidden" });
  await page.keyboard.insertText(prompt);
}

export async function exerciseRoom({
  initialLink,
  openPairedWindow,
  restartHost,
  markStage,
  databasePath,
  coordinator,
  coordinatorModel,
  reconnect,
  restoreDraft,
  prompt,
  reply,
  modelReached,
  releaseReply,
  verifyRequest,
  timeLimit,
}) {
  const viaCoordinator = coordinatorModel !== undefined;
  const recipient = viaCoordinator ? coordinator : room.invitee;
  const recipientModel = coordinatorModel ?? room.invitee.model;
  const mentionsExpected = viaCoordinator ? [] : [room.invitee.id];
  const { context, page } = await openPairedWindow(initialLink);
  markStage("room-create");
  await createTestRoom(page, coordinator);
  const { surface, user, answer, delivery, showDelivery } = roomSurface(
    page,
    prompt,
    reply,
    recipient,
  );
  markStage(viaCoordinator ? "room-unmentioned-composer" : "room-mention");
  if (restoreDraft) {
    markStage("room-remove-attachment-and-restore-draft");
    const editor = surface.getByRole("textbox", { name: "Message composer" });
    const name = "removed.txt";
    await editor.fill("Temporary draft");
    await surface.locator('[data-slot="composer-file-input"]').setInputFiles({
      name,
      mimeType: "text/plain",
      buffer: Buffer.from("Removed before publication"),
    });
    const remove = surface.getByRole("button", { name: "Remove attachment removed.txt" });
    await remove.click();
    await remove.waitFor({ state: "hidden" });
    await editor.fill(prompt);
    await page.reload({ waitUntil: "domcontentloaded" });
    await roomContact(page).click();
    await editor.waitFor();
    NodeAssert.equal(await editor.inputValue(), prompt);
    NodeAssert.equal(await remove.count(), 0);
  } else if (viaCoordinator) {
    await surface.getByRole("textbox", { name: "Message composer" }).click();
    await page.keyboard.insertText(prompt);
  } else {
    await fillRoomMention(page, surface, prompt);
  }

  markStage("room-send");
  await surface.locator('[data-slot="composer-send-button"]').click();
  await user.waitFor();
  markStage("room-recipient-working");
  await modelReached();
  verifyRequest(recipientModel);
  await showDelivery();
  const deliveryStatus = delivery.locator('[data-slot="room-delivery-status"]');
  await deliveryStatus.waitFor();
  NodeAssert.ok(
    ["accepted", "dispatching", "queued", "running", "replying", "waiting"].includes(
      await deliveryStatus.getAttribute("data-target-status"),
    ),
  );
  NodeAssert.equal(await answer.count(), 0);
  if (reconnect) {
    markStage("room-reconnect-before-reply");
    await reconnectBrowserRpc(page, timeLimit);
    await user.waitFor();
    await showDelivery();
    await deliveryStatus.waitFor();
    verifyRequest(recipientModel);
  }
  releaseReply();

  markStage("room-reply-and-receipt");
  await answer.waitFor();
  await delivery
    .locator('[data-slot="room-delivery-status"][data-target-status="completed"]')
    .waitFor();
  const before = await waitForCommittedExchange({
    databasePath,
    prompt,
    reply,
    coordinator,
    recipient,
    mentionsExpected,
    timeLimit,
  });
  if (restoreDraft) NodeAssert.equal(before.deliveries[0].attachmentCount ?? 0, 0);
  // Include the entire Room ledger (not a prompt-filtered subset): any second
  // publication/delivery is a failure even if its text differs from this fixture.
  verifyRequest(recipientModel);

  markStage("room-restart-and-open");
  await context.close();
  const fresh = await openPairedWindow(await restartHost());
  await roomContact(fresh.page).click();
  markStage("room-history");
  const after = roomSurface(fresh.page, prompt, reply, recipient);
  await after.user.waitFor();
  await after.answer.waitFor();
  await after.showDelivery();
  await after.delivery
    .locator('[data-slot="room-delivery-status"][data-target-status="completed"]')
    .waitFor();
  NodeAssert.equal(await after.user.count(), 1);
  NodeAssert.equal(await after.answer.count(), 1);
  NodeAssert.equal(await after.delivery.count(), 1);
  verifyRequest(recipientModel);
  NodeAssert.deepEqual(readRoomRows(databasePath), before);
}

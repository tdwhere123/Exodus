// Isolate Room assertions from the direct-message probe. Only the disposable Bot
// fixtures are seeded: create, mention, send, and reopen all use the normal UI.
import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeSqlite from "node:sqlite";
import * as NodeTimersPromises from "node:timers/promises";

import { reconnectBrowserRpc } from "./main-reconnect-journey.mjs";

export const room = {
  name: "Journey room",
  reviewer: {
    id: "journey-room-reviewer",
    name: "Journey reviewer",
    conversation: "journey-room-reviewer-main",
    model: "room-reviewer",
  },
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
        `SELECT message_id AS id, seq, author_kind AS author, author_bot_id AS botId,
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
       LEFT JOIN exodus_execution_bindings AS b ON b.binding_id = d.binding_id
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

function assertMembers(rows, coordinator, members) {
  NodeAssert.equal(rows.room.coordinator, coordinator.id);
  NodeAssert.deepEqual(rows.members.map(({ id }) => id).sort(), members.map(({ id }) => id).sort());
}

function assertExchange(user, answer, delivery, { recipient, mentionsExpected, prompt, reply }) {
  NodeAssert.equal(user.author, "user");
  NodeAssert.equal(user.status, "committed");
  NodeAssert.ok(user.body.includes(prompt));
  const mentions = JSON.parse(user.mentions).filter((mention) => mention.kind === "bot");
  NodeAssert.deepEqual(
    mentions.map(({ botId }) => botId),
    mentionsExpected,
  );
  NodeAssert.equal(answer.author, "bot");
  NodeAssert.equal(answer.status, "committed");
  NodeAssert.equal(answer.botId, recipient.id);
  NodeAssert.equal(answer.body, reply);
  NodeAssert.equal(answer.inReplyTo, user.id);
  NodeAssert.equal(delivery.status, "native_accepted");
  NodeAssert.equal(delivery.forMessage, user.id);
  NodeAssert.equal(delivery.recipient, recipient.id);
  NodeAssert.equal(delivery.bindingBot, recipient.id);
  NodeAssert.ok(delivery.thread && delivery.run && delivery.binding);
  NodeAssert.equal(delivery.bindingThread, delivery.thread);
  NodeAssert.equal(answer.thread, delivery.thread);
  NodeAssert.equal(answer.run, delivery.run);
}

async function waitForExchanges(databasePath, timeLimit, coordinator, members, exchanges) {
  const deadline = Date.now() + timeLimit;
  do {
    const rows = readRoomRows(databasePath);
    if (
      rows &&
      rows.messages.length >= exchanges.length * 2 &&
      rows.deliveries.length >= exchanges.length &&
      rows.deliveries.every(({ status }) => status === "native_accepted") &&
      rows.messages.every(({ status }) => status === "committed")
    ) {
      assertMembers(rows, coordinator, members);
      NodeAssert.equal(rows.messages.length, exchanges.length * 2);
      NodeAssert.equal(rows.deliveries.length, exchanges.length);
      for (const [index, exchange] of exchanges.entries()) {
        const user = rows.messages[index * 2];
        const delivery = rows.deliveries.find(({ forMessage }) => forMessage === user.id);
        NodeAssert.ok(delivery);
        assertExchange(user, rows.messages[index * 2 + 1], delivery, exchange);
      }
      return rows;
    }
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

export async function fillRoomMention(page, surface, prompt, recipient = room.invitee) {
  // Accessible textbox matches the previous rich editor and the new native textarea.
  const editor = surface.getByRole("textbox", { name: "Message composer" });
  await editor.click();
  await page.keyboard.insertText("@");
  const mentions = page.getByRole("listbox", { name: "Mentions" });
  await mentions
    .getByRole("option")
    .filter({
      has: page.getByText(recipient.name, { exact: true }),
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
  const before = await waitForExchanges(
    databasePath,
    timeLimit,
    coordinator,
    [coordinator, room.invitee],
    [{ prompt, reply, recipient, mentionsExpected }],
  );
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

export function roomHandoffRounds(coordinator, coordinatorModel) {
  const members = [coordinator, room.invitee, room.reviewer];
  return members.map((recipient, index) => ({
    recipient,
    model: index === 0 ? coordinatorModel : recipient.model,
    mentionsExpected: index === 0 ? [] : [recipient.id],
    prompt: `Handle step ${index + 1} of the Room handoff ${NodeCrypto.randomUUID()}.`,
    reply: `Receipt ${NodeCrypto.randomUUID()}. Literal @all and @${members[(index + 1) % members.length].name}.`,
  }));
}

async function inviteReviewer(page) {
  await roomContact(page).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Room settings", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Manage Room", exact: true });
  await settings.getByRole("combobox", { name: "Add Bot to Room", exact: true }).click();
  await page.getByRole("option", { name: room.reviewer.name, exact: true }).click();
  await settings.getByRole("button", { name: "Add member", exact: true }).click();
  await settings
    .locator('[data-slot="connected-room-member-picker"]')
    .getByText(room.reviewer.name, { exact: true })
    .waitFor();
  await page.keyboard.press("Escape");
  await settings.waitFor({ state: "hidden" });
}

async function checkHandoffReceipt(page, { prompt, reply, recipient }) {
  const { user, answer, showDelivery, delivery } = roomSurface(page, prompt, reply, recipient);
  await user.waitFor();
  await answer.waitFor();
  NodeAssert.equal(await user.count(), 1);
  NodeAssert.equal(await answer.count(), 1);
  await showDelivery();
  await delivery
    .locator('[data-slot="room-delivery-status"][data-target-status="completed"]')
    .waitFor();
  const details = page.getByRole("dialog", { name: "Delivery details", exact: true });
  NodeAssert.equal(await details.locator('[data-slot="room-delivery"]').count(), 1);
  await page.keyboard.press("Escape");
  await details.waitFor({ state: "hidden" });
}

export async function exerciseRoomHandoff({
  initialLink,
  openPairedWindow,
  restartHost,
  markStage,
  databasePath,
  coordinator,
  rounds,
  endpoint,
  timeLimit,
}) {
  const { context, page } = await openPairedWindow(initialLink);
  markStage("room-handoff-invite");
  await createTestRoom(page, coordinator);
  assertMembers(readRoomRows(databasePath), coordinator, [coordinator, room.invitee]);
  await inviteReviewer(page);
  const members = [coordinator, room.invitee, room.reviewer];
  const initial = readRoomRows(databasePath);
  assertMembers(initial, coordinator, members);
  NodeAssert.equal(initial.messages.length, 0);
  NodeAssert.equal(initial.deliveries.length, 0);
  NodeAssert.equal(endpoint.requestCount, 0);

  let before;
  for (const [index, round] of rounds.entries()) {
    markStage(`room-handoff-send-${index + 1}`);
    const { prompt, reply, recipient } = round;
    const { surface } = roomSurface(page, prompt, reply, recipient);
    if (index === 0) {
      await surface.getByRole("textbox", { name: "Message composer" }).fill(prompt);
    } else {
      await fillRoomMention(page, surface, prompt, recipient);
    }
    NodeAssert.equal(endpoint.requestCount, index);
    await surface.locator('[data-slot="composer-send-button"]').click();
    markStage(`room-handoff-receipt-${index + 1}`);
    await checkHandoffReceipt(page, round);
    before = await waitForExchanges(
      databasePath,
      timeLimit,
      coordinator,
      members,
      rounds.slice(0, index + 1),
    );
    NodeAssert.equal(endpoint.requestCount, index + 1);
    const request = endpoint.requests[index];
    NodeAssert.equal(request.method, "POST");
    NodeAssert.equal(request.url, "/v1/chat/completions");
    NodeAssert.equal(request.body.model, round.model);
    NodeAssert.ok(
      request.body.messages.some(
        ({ role, content }) => role === "user" && JSON.stringify(content).includes(prompt),
      ),
    );
    // The prior receipt is random and never copied into the next user prompt.
    if (index > 0) {
      NodeAssert.ok(JSON.stringify(request.body.messages).includes(rounds[index - 1].reply));
    }
  }
  for (const key of ["binding", "thread", "run"]) {
    const identities = new Set(before.deliveries.map((delivery) => delivery[key]));
    NodeAssert.equal(identities.size, rounds.length);
  }

  markStage("room-handoff-restart");
  await context.close();
  const fresh = await openPairedWindow(await restartHost());
  await roomContact(fresh.page).click();
  for (const round of rounds) await checkHandoffReceipt(fresh.page, round);
  NodeAssert.deepEqual(readRoomRows(databasePath), before);
  NodeAssert.equal(endpoint.requestCount, rounds.length);
}

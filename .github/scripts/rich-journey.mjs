import * as NodeAssert from "node:assert/strict";
import * as NodeSqlite from "node:sqlite";

const richSavedName = "Saved journey comparison";
const richItems = [
  { rowId: "row-a", cells: { item: "Journey Alpha", score: 10 } },
  { rowId: "row-b", cells: { item: "Journey Beta", score: 20 } },
];
export function richModelReplies({ title, reply, arm }) {
  const tool = (id, name, args) => ({
    chunks: [{ toolCalls: [{ id, name, arguments: args }] }],
  });
  const table = {
    columns: [
      { key: "item", label: "Item", valueType: "text", sortable: true },
      { key: "score", label: "Score", valueType: "number", sortable: true },
    ],
    rows: richItems,
  };
  // Same table and semantics; use each pinned version's advertised tool contract.
  return [
    tool("journey-search", "tool_search", { query: "exodus_ui" }),
    tool(
      "journey-view",
      "mcp__exodus__exodus_ui",
      arm === "candidate"
        ? { title, nodes: [["table", { id: "journey-table", ...table }]] }
        : {
            title,
            components: [{ kind: "table", componentId: "journey-table", ...table }],
          },
    ),
    { chunks: [{ text: reply }] },
  ];
}

function persistedRichView({ databasePath, conversationId, title, verifyRichSave }) {
  const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
  try {
    const savedFields = verifyRichSave ? ", saved_name AS savedName, reusable" : "";
    const rows = db
      .prepare(
        `SELECT view_id AS id, origin_binding_id AS binding, status${savedFields}
         FROM exodus_ui_views WHERE conversation_id = ? AND title = ?`,
      )
      .all(conversationId, title);
    const [view] = rows;
    NodeAssert.equal(rows.length, 1);
    NodeAssert.equal(view.status, "active");
    NodeAssert.ok(view.binding);
    // node:sqlite rows have a null prototype; compare semantic values consistently.
    return { ...view };
  } finally {
    db.close();
  }
}

async function visibleRichView(app, title) {
  const view = app.page.getByRole("region", { name: title, exact: true });
  await view.waitFor({ state: "visible" });
  NodeAssert.equal(await view.count(), 1);
  const table = view.getByRole("table");
  NodeAssert.equal(await table.count(), 1);
  for (const { cells } of richItems) {
    const label = table.getByRole("cell", { name: cells.item, exact: true });
    await label.waitFor({ state: "visible" });
    const row = table.getByRole("row").filter({ hasText: cells.item });
    NodeAssert.equal(
      await row.getByRole("cell", { name: String(cells.score), exact: true }).count(),
      1,
    );
  }
  return view;
}

async function observeSaveRpc(app, viewId, evidence) {
  const session = await app.context.newCDPSession(app.page).catch(() => null);
  if (!session) return null;
  const pending = new Set();
  // Observe only this view's save request on the real Chromium transport; keep no wire bodies.
  const packets = ({ response }) => {
    if (response.opcode !== 1 || response.payloadData.length > 262_144) return [];
    try {
      const decoded = JSON.parse(response.payloadData);
      return Array.isArray(decoded) ? decoded : [decoded];
    } catch {
      return [];
    }
  };
  session.on("Network.webSocketFrameSent", (frame) => {
    for (const packet of packets(frame)) {
      if (
        packet?._tag !== "Request" ||
        packet.tag !== "exodus.richContent.save" ||
        packet.payload?.viewId !== viewId ||
        evidence.requests >= 4
      )
        continue;
      evidence.requests++;
      pending.add(`${frame.requestId}:${packet.id}`);
    }
  });
  session.on("Network.webSocketFrameReceived", (frame) => {
    for (const packet of packets(frame)) {
      if (packet?._tag !== "Exit" || !pending.delete(`${frame.requestId}:${packet.requestId}`))
        continue;
      const result = packet.exit?.value;
      const reason = ["invalid_saved_name", "permission_denied", "view_missing"].includes(
        result?.reason,
      )
        ? result.reason
        : "other";
      evidence.outcomes.push(
        packet.exit?._tag !== "Success"
          ? "rpc_failure"
          : result?.kind === "saved"
            ? "saved"
            : result?.kind === "rejected"
              ? `rejected:${reason}`
              : "other",
      );
    }
  });
  evidence.observing = await session.send("Network.enable").then(
    () => true,
    () => false,
  );
  return session;
}

async function verifySaveAndRetry(app, view, readView, markStage) {
  const form = view.locator('[data-slot="rich-save-popover"]');
  const name = form.getByRole("textbox", { name: "Saved view name" });
  const reuse = form.getByRole("checkbox", { name: "Allow cross-conversation reuse" });
  const save = form.getByRole("button", { name: "Save", exact: true });
  const error = view.locator('[data-slot="rich-field-error"]');
  const saveView = view.getByRole("button", { name: "Save view", exact: true });
  const savedBadge = view.getByText(richSavedName, { exact: true });
  const tooLong = "N".repeat(121);
  const rpc = { observing: false, requests: 0, outcomes: [] };
  let session = null;
  try {
    markStage("rich-save-initial-db");
    const before = readView();
    NodeAssert.equal(before.savedName, null);
    NodeAssert.equal(before.reusable, 0);
    session = await observeSaveRpc(app, before.id, rpc);

    markStage("rich-save-open");
    await saveView.click();
    await form.waitFor({ state: "visible" });
    markStage("rich-save-fill-invalid-name");
    await name.fill(tooLong);
    NodeAssert.equal(await name.inputValue(), tooLong);
    markStage("rich-save-toggle-reusable");
    await reuse.check();
    markStage("rich-save-submit-invalid");
    await save.click();
    markStage("rich-save-await-rejection");
    await error.waitFor({ state: "visible" });
    markStage("rich-save-rejection-notice-and-draft");
    NodeAssert.equal(await error.textContent(), "Could not save this view. Try again.");
    NodeAssert.equal(await name.inputValue(), tooLong);
    NodeAssert.ok(await reuse.isChecked());
    markStage("rich-save-rejection-did-not-write");
    NodeAssert.deepEqual(readView(), before);

    markStage("rich-save-correct-draft");
    await name.fill(richSavedName);
    markStage("rich-save-submit-valid");
    await save.click();
    markStage("rich-save-await-form-close");
    await form.waitFor({ state: "hidden" });
    markStage("rich-save-await-badge");
    await savedBadge.waitFor({ state: "visible" });
    markStage("rich-save-confirm-db");
    NodeAssert.deepEqual(readView(), { ...before, savedName: richSavedName, reusable: 1 });
  } catch (failure) {
    const ui = await Promise.all([
      saveView.count(),
      form.count(),
      name.count(),
      reuse.count(),
      save.count(),
      error.count(),
      savedBadge.count(),
      name.evaluateAll((nodes) =>
        nodes.slice(0, 1).map((field) => ({
          length: field.value.length,
          maxLength: field.maxLength,
          disabled: field.disabled,
        })),
      ),
      reuse.evaluateAll((nodes) => nodes.slice(0, 1).map((field) => field.checked)),
    ]).catch(() => null);
    let db = null;
    try {
      const row = readView();
      db = {
        saved: row.savedName !== null,
        matchesFixture: row.savedName === richSavedName,
        reusable: row.reusable === 1,
      };
    } catch {
      // Preserve the original failure, including failed initial-row assertions.
    }
    console.error(
      "Rich save evidence:",
      JSON.stringify({
        kind:
          failure?.name === "AssertionError"
            ? "assertion"
            : failure?.name === "TimeoutError"
              ? "timeout"
              : "other",
        rpc,
        ui:
          ui === null
            ? null
            : {
                saveViewButtons: ui[0],
                forms: ui[1],
                names: ui[2],
                reuseChecks: ui[3],
                submitButtons: ui[4],
                alerts: ui[5],
                badges: ui[6],
                nameInput: ui[7],
                reuseChecked: ui[8],
              },
        db,
      }),
    );
    throw failure;
  } finally {
    await session?.detach().catch(() => undefined);
  }
}

export async function exerciseRich({
  initialLink,
  openBot,
  restartHost,
  title,
  arm,
  prompt,
  reply,
  endpoint,
  databasePath,
  conversationId,
  waitForPersistedExchange,
  markStage,
}) {
  const verifyRichSave = arm === "candidate";
  const readView = () => persistedRichView({ databasePath, conversationId, title, verifyRichSave });
  markStage("rich-main-first-send");
  let app = await openBot(initialLink);
  await app.page.locator('[data-slot="composer-input"]').fill(prompt);
  await app.page.locator('[data-slot="composer-send-button"]').click();
  await app.timeline.getByText(prompt, { exact: true }).waitFor();
  await app.timeline.getByText(reply, { exact: true }).waitFor();
  markStage("rich-real-tool-result-and-render");
  NodeAssert.equal(endpoint.requestCount, 3);
  const toolsAt = (ix) => endpoint.requests[ix].body.tools.map((tool) => tool.function?.name);
  NodeAssert.ok(toolsAt(0).includes("tool_search"));
  NodeAssert.ok(!toolsAt(0).includes("mcp__exodus__exodus_ui"));
  NodeAssert.ok(toolsAt(1).includes("mcp__exodus__exodus_ui"));
  NodeAssert.ok(
    endpoint.requests[2].body.messages.some(
      ({ role, tool_call_id: id }) => role === "tool" && id === "journey-view",
    ),
  );
  const view = await visibleRichView(app, title);
  if (verifyRichSave) {
    await verifySaveAndRetry(app, view, readView, markStage);
  }
  const before = readView();
  NodeAssert.equal(before.binding, (await waitForPersistedExchange()).binding.id);
  markStage("rich-host-restart-and-fresh-browser");
  await app.context.close();
  app = await openBot(await restartHost());
  const reopened = await visibleRichView(app, title);
  if (verifyRichSave) await reopened.getByText(richSavedName, { exact: true }).waitFor();
  NodeAssert.deepEqual(readView(), before);
  NodeAssert.equal(endpoint.requestCount, 3);
  console.log(
    verifyRichSave
      ? "PASS: model-built table, invalid-name rejection with draft retained, save retry, and fresh-browser replay after Host restart."
      : "PASS: model-built table and fresh-browser replay after Host restart.",
  );
}

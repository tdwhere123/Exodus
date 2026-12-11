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
    return view;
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

async function verifySaveAndRetry(view, readView) {
  const before = readView();
  NodeAssert.equal(before.savedName, null);
  NodeAssert.equal(before.reusable, 0);
  await view.getByRole("button", { name: "Save view", exact: true }).click();
  const form = view.locator('[data-slot="rich-save-popover"]');
  const name = form.getByRole("textbox", { name: "Saved view name" });
  const save = form.getByRole("button", { name: "Save", exact: true });
  const tooLong = "N".repeat(121);
  await name.fill(tooLong);
  await form.getByRole("checkbox", { name: "Allow cross-conversation reuse" }).check();
  await save.click();
  const error = view.locator('[data-slot="rich-field-error"]');
  await error.waitFor({ state: "visible" });
  NodeAssert.equal(await error.textContent(), "Could not save this view. Try again.");
  NodeAssert.equal(await name.inputValue(), tooLong);
  NodeAssert.deepEqual(readView(), before);

  await name.fill(richSavedName);
  await save.click();
  await form.waitFor({ state: "hidden" });
  await view.getByText(richSavedName, { exact: true }).waitFor();
  NodeAssert.deepEqual(readView(), { ...before, savedName: richSavedName, reusable: 1 });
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
    markStage("rich-invalid-name-and-save-retry");
    await verifySaveAndRetry(view, readView);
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

import * as NodeAssert from "node:assert/strict";
import * as NodeSqlite from "node:sqlite";
import { openExtensionSources, previewExtension } from "./extension-journey.mjs";

const id = "personal.capitals";
const description =
  "Make two private versions for review. Uppercase text in the first. Strip Markdown headings before uppercasing in the second, with manual preview for both.";
const reply = "Both versions await your review.";
const tool = "exodus_extensions";
const name = "mcp__exodus__" + tool;
const button = (root, label) => root.getByRole("button", { name: label, exact: true });

async function drafts() {
  const { buildDocumentPackage } =
    await import("../../packages/observation-core/src/documentPackage.ts");
  return ["1.0.0", "1.1.0"].map((version, index) => {
    const steps = index === 0 ? [] : [{ op: "stripMarkdownHeadings" }];
    return buildDocumentPackage({
      manifest: { apiVersion: 1, id, version, provides: { name: id, major: 1 }, input: "document" },
      title: "Capital letters",
      permissions: ["selection", "manualInput"],
      program: { apiVersion: 1, steps: [...steps, { op: "uppercase" }] },
      tests: [{ input: "# Notes", expected: index === 0 ? "# NOTES" : "NOTES" }],
    });
  });
}

export async function extensionAuthorReplies() {
  const call = (callId, input) => ({
    chunks: [{ toolCalls: [{ id: callId, name, arguments: { input } }] }],
  });
  return [
    {
      chunks: [{ toolCalls: [{ id: "find", name: "tool_search", arguments: { query: tool } }] }],
    },
    call("catalog", { action: "search", query: id }),
    ...(await drafts()).map((json, index) => call("draft" + index, { action: "draft", json })),
    { chunks: [{ text: reply }] },
  ];
}

async function decide(page, json, approve, receipt) {
  const { manifest, title } = JSON.parse(json);
  const card = page.getByRole("region", { name: "Installation request" }).filter({
    has: page.getByText(manifest.version, { exact: true }),
  });
  await card.getByText(title, { exact: true }).waitFor();
  await card.getByText("Private draft", { exact: true }).waitFor();
  await card.getByText(/1 tests passed in isolation/).waitFor();
  await card.getByText("Requested access: Selected text · Manual input").waitFor();
  await card.getByText("Review package", { exact: true }).click();
  await card.getByText(id, { exact: true }).waitFor();
  NodeAssert.equal(await card.locator("pre").textContent(), json);
  NodeAssert.equal(await card.locator("code").textContent(), receipt.digest);
  await button(card, approve ? "Approve installation" : "Decline").click();
  await card
    .getByRole("status")
    .filter({ hasText: approve ? "Installation approved" : "Installation declined" })
    .waitFor();
}

export async function exerciseExtensionAuthor({
  page,
  app,
  bot,
  endpoint,
  databasePath,
  markStage,
}) {
  markStage("extensions-author-request");
  const sources = await openExtensionSources(page);
  const note = sources.locator("[data-extension-note]");
  await note.locator("summary").click();
  await note.locator("label").filter({ hasText: bot.name }).click();
  await note.getByLabel("What would you like to do?").fill(description);
  await button(note, "Send in chat").click();
  await note.getByText("Request accepted. Check Main for the reply.").waitFor();
  await button(page, "Back to workspace").click();

  markStage("extensions-author-model-receipts");
  await app.timeline.getByText(reply, { exact: true }).waitFor();
  const requests = endpoint.requests;
  NodeAssert.equal(requests.length, 5);
  NodeAssert.ok(
    requests[0].body.messages.some(
      ({ role, content }) => role === "user" && JSON.stringify(content).includes(description),
    ),
  );
  const tools = (index) => requests[index].body.tools.map((item) => item.function.name);
  NodeAssert.ok(tools(0).includes("tool_search"));
  NodeAssert.ok(!tools(0).includes(name));
  NodeAssert.ok(tools(1).includes(name));
  // Only an empty catalog search returns a draft example.
  NodeAssert.ok(
    requests[2].body.messages.some(
      ({ role, content }) => role === "tool" && JSON.stringify(content).includes("personal.upper"),
    ),
  );

  const [first, second] = await drafts();
  const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
  try {
    const receipts = db.prepare(
      `SELECT request_id, digest, status, run_id FROM exodus_extension_requests
       WHERE conversation_id=? AND bot_id=? ORDER BY rowid`,
    );
    const rows = receipts.all(bot.conversation, bot.id);
    NodeAssert.deepEqual(
      rows.map((row) => row.status),
      ["pending", "pending"],
    );
    NodeAssert.equal(rows[0].run_id, rows[1].run_id);
    for (const [index, row] of rows.entries()) {
      NodeAssert.ok(requests[index + 3].rawBody.includes(row.request_id));
      NodeAssert.ok(requests[index + 3].rawBody.includes(row.digest));
    }
    const packages = db.prepare(
      "SELECT document, source, digest FROM exodus_document_packages WHERE extension_id=?",
    );
    NodeAssert.equal(packages.all(id).length, 0);
    markStage("extensions-author-decline");
    await decide(page, first, false, rows[0]);
    NodeAssert.equal(packages.all(id).length, 0);
    markStage("extensions-author-approve");
    await decide(page, second, true, rows[1]);
    NodeAssert.deepEqual(
      receipts.all(bot.conversation, bot.id).map((row) => row.status),
      ["rejected", "approved"],
    );
    NodeAssert.deepEqual(
      packages.all(id).map((row) => ({ ...row })),
      [{ document: second, source: "personal", digest: rows[1].digest }],
    );
  } finally {
    db.close();
  }

  markStage("extensions-author-private-preview");
  await page.getByTestId("shell-cluster-capabilities").press("Enter");
  await page.getByRole("tab", { name: "Installed & connected" }).click();
  await page.getByRole("searchbox", { name: "Search installed extensions" }).fill(id);
  await page.locator(`[data-extension-origin="package:${id}"]`).click();
  const detail = page.locator("[data-market-package]");
  await detail.getByText("1.1.0", { exact: true }).waitFor();
  await previewExtension(detail, bot, "# New title", "NEW TITLE");
  await button(detail, "Uninstall").click();
  await detail.locator("header").getByText("Not installed", { exact: true }).waitFor();
  NodeAssert.equal(endpoint.requestCount, 5);
}

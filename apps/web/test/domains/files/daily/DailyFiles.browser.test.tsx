import { registerExodusViewManifests } from "~/space/exodusViewManifests";
import {
  BotId,
  EnvironmentId,
  ProjectId,
  Revision,
  SourceId,
  ThreadId,
  MessageId,
  RunId,
} from "@exodus/contracts/protocol/identity";
import type {
  WorkbenchDocument,
  WorkbenchDocumentCommand,
  WorkbenchDocumentResult,
} from "@exodus/contracts/workspace";
import { expect, it, vi } from "vite-plus/test";
import { GTProvider } from "gt-react";
import zh from "~/i18n/translations/zh.json";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../render";
import { DailyFiles } from "~/domains/files/daily/DailyFiles";
import { MessageDocumentAction } from "~/domains/conversation/history/SelectedMessageActions";
import { createSpaceStore, SpaceStoreContext } from "~/space/spaceStore";
import "~/index.css";

const draftScope = {};
const draftAccess = { current: () => draftScope, subscribe: () => () => {} };

const botId = BotId.make("maple");
const projectId = ProjectId.make("lake");
const documents: WorkbenchDocument[] = [
  "Notes.md",
  "Sketch.md",
  "Itinerary.md",
  "Books.md",
  "Recipes.md",
].map((title, i) => ({
  documentId: String(i),
  title,
  ownerBotId: botId,
  sharedWith: [],
  updatedAt: "2026-12-10T00:00:00.000Z",
  projectId: i === 2 ? projectId : null,
}));
const revision = { digest: "a".repeat(64), mtimeNs: "100" };
const common = {
  bots: [{ botId, name: "Maple" }],
  projects: [{ id: projectId, title: "Lake" }],
  canWrite: true,
  visible: true,
};

it("keeps a single list of recent documents in read-only mode and filters by companion", async () => {
  await page.viewport(728, 460);
  const partners = [
    { botId, name: "小满", avatar: "xi" },
    { botId: BotId.make("autumn"), name: "知秋", avatar: "mira" },
    { botId: BotId.make("green"), name: "青禾", avatar: "ren" },
  ];
  const files = [
    "湖畔随笔.md",
    "十二月的书单.md",
    "山谷拍摄手记.md",
    "给明年的信.md",
    "清晨的散步路线.md",
    "咖啡豆记录.md",
    "周末读书会.md",
  ].map((title, i) => ({
    ...documents[i % documents.length]!,
    documentId: String(i),
    title,
    ownerBotId: partners[i % 3]!.botId,
  }));
  await using screen = await render(
    <GTProvider locale="zh" translations={{ en: {}, zh }}>
      <div data-exodus-shell="" style={{ width: 728, height: 460 }}>
        <DailyFiles
          draftAccess={draftAccess}
          {...common}
          canWrite={false}
          bots={partners}
          projects={[{ id: projectId, title: "旅行相册" }]}
          environmentId={EnvironmentId.make("daily-readonly")}
          execute={async () => ({ kind: "list", documents: files })}
          onProject={vi.fn()}
        />
      </div>
    </GTProvider>,
    { router: false },
  );
  await expect.element(screen.getByText("湖畔随笔.md")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "新建文档" })).not.toBeInTheDocument();
  await screen.getByRole("searchbox").fill("知秋");
  await expect.element(screen.getByText("湖畔随笔.md")).not.toBeInTheDocument();
  await expect.element(screen.getByText("十二月的书单.md")).toBeVisible();
});

it("opens only the requested file, remembers it and keeps a conflicting edit", async () => {
  await page.viewport(900, 620);
  const execute = vi.fn(
    async (input: WorkbenchDocumentCommand): Promise<WorkbenchDocumentResult> => {
      if (input.action === "list") return { kind: "list", documents };
      if (input.action === "read")
        return { kind: "read", document: documents[0]!, contents: "Morning", ...revision };
      return { kind: "conflict" };
    },
  );
  const onProject = vi.fn();
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {}, zh }}>
      <div data-exodus-shell="" style={{ width: 800, height: 540 }}>
        <DailyFiles
          draftAccess={draftAccess}
          {...common}
          environmentId={EnvironmentId.make("daily-read")}
          execute={execute}
          onProject={onProject}
        />
      </div>
    </GTProvider>,
    { router: false },
  );
  const notes = screen.getByRole("button", { name: /Notes.md/ });
  await expect.element(notes).toBeVisible();
  expect(execute).toHaveBeenCalledExactlyOnceWith({ action: "list", includeTrash: true });
  await screen.getByRole("button", { name: "Lake", exact: true }).click();
  expect(onProject).toHaveBeenCalledWith(projectId);
  await notes.click();
  await screen.getByRole("button", { name: "Favorite", exact: true }).click();
  const back = screen.getByRole("button", { name: "Back to files" });
  await back.click();
  for (const name of ["Recently opened", "Favorites"]) {
    await screen.getByRole("button", { name, exact: true }).click();
    await expect.element(notes).toBeVisible();
    await expect.element(screen.getByText("Sketch.md")).not.toBeInTheDocument();
  }
  await notes.click();
  const editor = screen.getByRole("textbox", { name: "Notes.md" });
  await editor.click();
  await userEvent.keyboard("{End}!");
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  expect(execute).toHaveBeenLastCalledWith({
    action: "edit",
    documentId: "0",
    contents: "Morning!",
    expectedDigest: revision.digest,
    expectedMtimeNs: "100",
  });
  await expect
    .element(
      screen.getByText("The file already exists or has changed. Your changes were not saved."),
    )
    .toBeVisible();
  await expect.element(editor).toHaveTextContent("Morning!");
  await expect.element(back).toBeDisabled();
  await screen.getByRole("button", { name: "Discard" }).click();
  await back.click();
});

it("retains the dirty draft across eviction without silently replacing a newer Host revision", async () => {
  const environmentId = EnvironmentId.make("daily-draft-eviction");
  let body = "Morning";
  let version = revision;
  const execute = vi.fn(
    async (input: WorkbenchDocumentCommand): Promise<WorkbenchDocumentResult> => {
      if (input.action === "list") return { kind: "list", documents };
      return { kind: "read", document: documents[0]!, contents: body, ...version };
    },
  );
  const pane = (
    <GTProvider locale="en" translations={{ en: {}, zh }}>
      <div data-exodus-shell="" style={{ width: 800, height: 540 }}>
        <DailyFiles
          draftAccess={draftAccess}
          {...common}
          environmentId={environmentId}
          execute={execute}
          onProject={vi.fn()}
        />
      </div>
    </GTProvider>
  );
  await page.viewport(900, 620);
  await using screen = await render(pane, { router: false });
  const notes = screen.getByRole("button", { name: /Notes.md/ });
  const editor = screen.getByRole("textbox", { name: "Notes.md" });
  await notes.click();
  await editor.click();
  await userEvent.keyboard("{End}!");
  await expect.element(editor).toHaveTextContent("Morning!");
  await screen.rerender(null);
  body = "Updated outside Exodus";
  version = { digest: "b".repeat(64), mtimeNs: "120" };
  await screen.rerender(pane);
  await notes.click();
  await expect.element(editor).toHaveTextContent("Morning!");
  await expect
    .element(
      screen.getByText("The file already exists or has changed. Your changes were not saved."),
    )
    .toBeVisible();
  const reads = () => execute.mock.calls.filter(([request]) => request.action === "read");
  expect(reads()).toHaveLength(2);
  await screen.getByRole("button", { name: "Compare with the current file" }).click();
  await expect.element(screen.getByText("Updated outside Exodus", { exact: true })).toBeVisible();
  await expect.element(editor).toHaveTextContent("Morning!");
  await screen.getByRole("button", { name: "Use current version as the base" }).click();
  await expect.element(editor).toHaveTextContent("Morning!");
  expect(execute.mock.calls.some(([request]) => request.action === "edit")).toBe(false);
  await screen.getByRole("button", { name: "Discard" }).click();
  await expect.element(editor).toHaveTextContent("Updated outside Exodus");
  expect(reads()).toHaveLength(4);
});

it("offers the companion folder without a project in a narrow pane and retries a failed list", async () => {
  let failed = true;
  const execute = vi.fn(
    async (input: WorkbenchDocumentCommand): Promise<WorkbenchDocumentResult> => {
      if (input.action === "list")
        return failed ? { kind: "denied" } : { kind: "list", documents: [] };
      return { kind: "saved", document: documents[0]!, ...revision };
    },
  );
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {}, zh }}>
      <div data-exodus-shell="" style={{ width: 320, height: 510 }}>
        <DailyFiles
          draftAccess={draftAccess}
          {...common}
          projects={[]}
          environmentId={EnvironmentId.make("daily-new")}
          execute={execute}
          onProject={vi.fn()}
        />
      </div>
    </GTProvider>,
    { router: false },
  );
  await expect.element(screen.getByRole("alert")).toBeVisible();
  failed = false;
  await screen.getByRole("button", { name: "Refresh" }).click();
  await expect.element(screen.getByText("No documents here yet.")).toBeVisible();
  await screen.getByRole("button", { name: "Toggle file navigation" }).click();
  await screen.getByRole("button", { name: "Maple" }).click();
  await screen.getByRole("button", { name: "New document" }).click();
  await screen.getByRole("textbox", { name: "Document name" }).fill("Notes");
  await screen.getByRole("button", { name: "Create" }).click();
  await expect.element(screen.getByRole("textbox", { name: "Notes.md" })).toBeVisible();
  expect(execute).toHaveBeenLastCalledWith({
    action: "create",
    name: "Notes.md",
    botId,
    contents: "",
  });
});

it("limits cleanup to managed files and waits for confirmation before permanent deletion", async () => {
  await page.viewport(920, 640);
  const peer = BotId.make("peer");
  const managed = { ...documents[0]!, byteSize: 12, sharedWith: [peer] };
  const received = { ...documents[1]!, byteSize: 32, ownerBotId: peer, sharedWith: [botId] };
  let trashed = false;
  const execute = vi.fn(
    async (input: WorkbenchDocumentCommand): Promise<WorkbenchDocumentResult> => {
      if (input.action === "list")
        return {
          kind: "list",
          documents: [
            trashed ? { ...managed, trashToken: "token" } : managed,
            received,
            documents[2]!,
            {
              ...documents[2]!,
              documentId: "external-trash",
              title: "External.md",
              trashToken: "external",
            },
          ],
        };
      if (input.action === "trash") trashed = true;
      return { kind: "ok" };
    },
  );
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <div data-exodus-shell="" style={{ width: 920, height: 640 }}>
        <DailyFiles
          draftAccess={draftAccess}
          {...common}
          initialBotId={botId}
          environmentId={EnvironmentId.make("daily-trash")}
          bots={[...common.bots, { botId: peer, name: "Oak" }]}
          execute={execute}
          onProject={vi.fn()}
        />
      </div>
    </GTProvider>,
    { router: false },
  );
  await expect.element(screen.getByText("Notes.md")).toBeVisible();
  await expect.element(screen.getByText("Itinerary.md")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Select", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: /Sketch.md/ })).toBeDisabled();
  await screen.getByRole("button", { name: /Notes.md/ }).click();
  await screen.getByRole("button", { name: "Move to trash" }).click();
  await expect.element(screen.getByRole("button", { name: /Notes.md/ })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Trash", exact: true }).click();
  await expect.element(screen.getByText("External.md")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Select", exact: true }).click();
  await screen.getByRole("button", { name: /Notes.md/ }).click();
  await screen.getByRole("button", { name: "Delete permanently" }).click();
  expect(execute.mock.calls.some(([input]) => input.action === "purge")).toBe(false);
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete permanently" }).click();
  expect(execute).toHaveBeenCalledWith({
    action: "purge",
    documentId: managed.documentId,
    trashToken: "token",
    confirmed: true,
  });
});

const source = { sourceId: SourceId.make("main-reply:sample"), revision: Revision.make(1) };
const delivery = {
  kind: "delivery",
  source,
  ownerBotId: botId,
  digest: "b".repeat(64),
  contents: "Delivered text",
  documentId: null,
  locator: {
    kind: "thread_message",
    threadId: ThreadId.make("thread"),
    messageId: MessageId.make("sample"),
  },
} as const;

function pane(
  id: string,
  execute: (input: WorkbenchDocumentCommand) => Promise<WorkbenchDocumentResult>,
  fromMessage = false,
) {
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <div data-exodus-shell="" style={{ width: 890, height: 630 }}>
        <DailyFiles
          {...common}
          environmentId={EnvironmentId.make(id)}
          draftAccess={draftAccess}
          bots={[...common.bots, { botId: BotId.make("oak"), name: "Oak" }]}
          execute={execute}
          onProject={vi.fn()}
          deliverySource={fromMessage ? source : undefined}
        />
      </div>
    </GTProvider>
  );
}

it("creates from the authorized message, opens its exact delivered revision and shares the same file", async () => {
  await page.viewport(930, 700);
  let linked = false;
  let shared = false;
  const document = documents[0]!;
  const execute = vi.fn(
    async (input: WorkbenchDocumentCommand): Promise<WorkbenchDocumentResult> => {
      if (input.action === "list") return { kind: "list", documents: linked ? [document] : [] };
      if (input.action === "delivery")
        return { ...delivery, documentId: linked ? document.documentId : null };
      if (input.action === "create") {
        linked = true;
        return { kind: "saved", document, ...revision };
      }
      if (input.action === "read")
        return {
          kind: "read",
          document: { ...document, sharedWith: shared ? [BotId.make("oak")] : [] },
          contents: "Current text",
          ...revision,
        };
      if (input.action === "history")
        return {
          kind: "history",
          origins: [{ ...source, digest: delivery.digest }],
          edits: [],
          versions: [{ digest: delivery.digest, capturedAt: document.updatedAt }],
        };
      if (input.action === "version")
        return { kind: "version", digest: input.digest, contents: "Historical revision" };
      if (input.action === "exportDocument")
        return {
          kind: "transfer",
          result: { kind: "preflight", missing: ["assets/lake.png"], degraded: [], required: [] },
        };
      shared = input.action === "share";
      return { kind: "ok" };
    },
  );
  await using screen = await render(pane("daily-message", execute, true), { router: false });
  await screen.getByRole("textbox", { name: "Document name" }).fill("Notes");
  await screen.getByRole("button", { name: "Save as document" }).click();
  await expect.element(screen.getByRole("textbox", { name: "Notes.md" })).toBeVisible();
  expect(execute).toHaveBeenCalledWith({
    action: "create",
    botId,
    name: "Notes.md",
    contents: delivery.contents,
    source,
  });
  await screen.getByRole("button", { name: "Back to files" }).click();
  await screen.getByRole("button", { name: "Open document at delivered version" }).click();
  await expect.element(screen.getByText("Delivered text")).toBeVisible();
  await expect
    .element(screen.getByRole("textbox", { name: "Notes.md" }))
    .toHaveTextContent("Current text");
  await screen.getByRole("button", { name: "Version history" }).click();
  await screen.getByRole("button", { name: /From message/ }).click();
  await expect.element(screen.getByText("Historical revision")).toBeVisible();
  await screen.getByRole("button", { name: "Share with Oak" }).click();
  await screen.getByRole("button", { name: "Revoke sharing with Oak" }).click();
  await expect.element(screen.getByRole("button", { name: "Share with Oak" })).toBeVisible();
  await screen.getByRole("button", { name: "Convert and download" }).click();
  await expect.element(screen.getByText(/assets\/lake.png/)).toBeVisible();
  expect(execute).toHaveBeenCalledWith({
    action: "exportDocument",
    documentId: document.documentId,
    format: "package",
    ...revision,
  });
  expect(execute.mock.calls.filter(([x]) => x.action === "create")).toHaveLength(1);
  await screen.getByRole("button", { name: "Split" }).click();
  await expect.element(screen.getByLabelText("Markdown preview")).toBeVisible();
});

it("previews an authorized reply before applying it to the pinned document", async () => {
  const reply = { documentId: "0", runId: RunId.make("edit") };
  const execute = vi.fn(
    async (input: WorkbenchDocumentCommand): Promise<WorkbenchDocumentResult> => {
      if (input.action === "list") return { kind: "list", documents };
      if (input.action === "delivery") return { ...delivery, reply };
      if (input.action === "read")
        return { kind: "read", document: documents[0]!, contents: "Draft", ...revision };
      if (input.action === "applyReply" && input.mode.kind === "preview")
        return { kind: "preview", contents: "Edited", conflicts: [] };
      return { kind: "conflict" };
    },
  );
  await using screen = await render(pane("daily-reply", execute, true), { router: false });
  await screen.getByRole("button", { name: "Review reply in original document" }).click();
  await screen.getByRole("button", { name: "Preview reply edit" }).click();
  await expect.element(screen.getByText("Edited")).toBeVisible();
  expect(execute).toHaveBeenLastCalledWith({
    action: "applyReply",
    ...reply,
    expectedDigest: revision.digest,
    expectedMtimeNs: revision.mtimeNs,
    protectedLines: [],
    mode: { kind: "preview", draft: "Draft" },
  });
  await screen.getByRole("button", { name: "Confirm revision" }).click();
  expect(execute).toHaveBeenLastCalledWith(
    expect.objectContaining({
      action: "applyReply",
      ...reply,
      mode: { kind: "commit", editor: "clean" },
    }),
  );
  await expect.element(screen.getByText(/Could not confirm the operation/)).toBeVisible();
});

it("confirms record-only cleanup and restores under a user-chosen name", async () => {
  const execute = vi.fn(
    async (input: WorkbenchDocumentCommand): Promise<WorkbenchDocumentResult> =>
      input.action === "list"
        ? {
            kind: "list",
            documents: [
              { ...documents[0]!, byteSize: null, missingFile: true },
              { ...documents[1]!, trashToken: "bin", byteSize: 14 },
            ],
          }
        : { kind: "ok" },
  );
  await using screen = await render(pane("daily-missing", execute), { router: false });
  await expect.element(screen.getByText("Notes.md")).toBeVisible();
  await screen.getByRole("button", { name: "Select", exact: true }).click();
  await screen.getByRole("button", { name: /Notes.md/ }).click();
  await screen.getByRole("button", { name: "Remove missing records" }).click();
  expect(execute.mock.calls.some(([input]) => input.action === "forgetMissing")).toBe(false);
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Remove missing records" })
    .click();
  expect(execute).toHaveBeenCalledWith({
    action: "forgetMissing",
    documentId: "0",
    title: "Notes.md",
    confirmed: true,
    trashToken: null,
  });
  await screen.getByRole("button", { name: "Trash", exact: true }).click();
  await screen.getByRole("button", { name: "Select", exact: true }).click();
  await screen.getByRole("button", { name: /Sketch.md/ }).click();
  await screen.getByRole("button", { name: "Restore", exact: true }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByRole("textbox").fill("New sketch.md");
  await dialog.getByRole("button", { name: "Restore", exact: true }).click();
  expect(execute).toHaveBeenCalledWith({
    action: "restore",
    documentId: "1",
    trashToken: "bin",
    name: "New sketch.md",
  });
});

it("opens the source reference without persisting the message body or sending a command", async () => {
  const environmentId = EnvironmentId.make("message-host");
  const store = createSpaceStore({ storage: null, windowStorage: null });
  registerExodusViewManifests(store);
  const open = vi.spyOn(store, "addViewToResources");
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <SpaceStoreContext value={store}>
        <MessageDocumentAction environmentId={environmentId} source={source} />
      </SpaceStoreContext>
    </GTProvider>,
    { router: false },
  );
  await screen.getByRole("button", { name: "Open or save as document" }).click();
  expect(open).toHaveBeenCalledExactlyOnceWith({
    kind: "daily-files",
    delivery: { environmentId, ...source },
  });
});

it("uses structured managed table and JSON edits with the same revision guards", async () => {
  const rows = [
    { ...documents[0]!, title: "data.csv" },
    { ...documents[1]!, title: "record.json" },
  ];
  const execute = vi.fn(
    async (input: WorkbenchDocumentCommand): Promise<WorkbenchDocumentResult> => {
      if (input.action === "list") return { kind: "list", documents: rows };
      if (input.action === "read")
        return {
          kind: "read",
          document: rows[Number(input.documentId)]!,
          contents: input.documentId === "0" ? "name,city\nAda,Taipei\n" : '{"name":"Ada"}',
          ...revision,
        };
      if (input.action === "edit")
        return { kind: "saved", document: rows[Number(input.documentId)]!, ...revision };
      return { kind: "denied" };
    },
  );
  await using screen = await render(pane("structured-docs", execute), { router: false });
  await screen.getByRole("button", { name: /data.csv/ }).click();
  await screen.getByRole("combobox", { name: "Editor mode" }).selectOptions("table");
  await screen.getByRole("gridcell", { name: "Ada" }).dblClick();
  await screen.getByRole("gridcell", { name: "Row 2, column 1" }).fill("Grace");
  await userEvent.keyboard("{Enter}");
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  expect(execute).toHaveBeenCalledWith({
    action: "edit",
    documentId: "0",
    contents: "name,city\nGrace,Taipei\n",
    expectedDigest: revision.digest,
    expectedMtimeNs: revision.mtimeNs,
  });
  await screen.getByRole("button", { name: "Back to files" }).click();
  await screen.getByRole("button", { name: /record.json/ }).click();
  await screen.getByRole("combobox", { name: "Editor mode" }).selectOptions("tree");
  await screen.getByRole("textbox", { name: "name", exact: true }).fill("Lee");
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  expect(execute).toHaveBeenCalledWith({
    action: "edit",
    documentId: "1",
    contents: '{"name":"Lee"}',
    expectedDigest: revision.digest,
    expectedMtimeNs: revision.mtimeNs,
  });
});

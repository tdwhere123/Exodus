import { BotId, EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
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

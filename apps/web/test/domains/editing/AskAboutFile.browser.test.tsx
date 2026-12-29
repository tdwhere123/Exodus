import type { DocumentExtensionState } from "@exodus/contracts/observation";
import { BotId, EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../render";
import { AskAboutFile } from "~/domains/editing/observation/AskAboutFile";
import "~/index.css";

const { send, query } = vi.hoisted(() => ({ send: vi.fn(), query: vi.fn() }));
vi.mock("@effect/atom-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@effect/atom-react")>()),
  useAtomValue: () => 1,
}));
vi.mock("~/rpc/environmentQuery", () => ({
  useEnvironmentQuery: (atom: unknown) => (atom ? query() : { isSuccess: false }),
}));
vi.mock("~/environments/exodus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/environments/exodus")>()),
  useExodusDomainProjection: () => ({
    status: "ready",
    state: {
      conversations: {},
      currentBindings: {},
      bots: {
        a: { botId: "a", name: "A", lifecycle: "active" },
        b: { botId: "b", name: "B", lifecycle: "active" },
        c: { botId: "c", name: "C", lifecycle: "active" },
      },
      grants: {
        a: { projectId: "project", botId: "a", status: "active" },
        b: { projectId: "project", botId: "b", status: "revoked" },
        c: { projectId: "project", botId: "c", status: "active" },
      },
    },
  }),
  useExodusDispatchCommand: () => send,
  newExodusRequestId: () => "ask-current-file",
}));

const range = { start: 4, end: 10 };
function view(selection: () => typeof range | null) {
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <AskAboutFile
        environmentId={EnvironmentId.make("local")}
        target={{
          projectId: ProjectId.make("project"),
          directory: "/project",
          relativePath: "note.ts",
        }}
        revision={{ digest: "a".repeat(64), mtimeNs: "123", byteSize: 31 }}
        range={range}
        selection={selection}
        diagnostics={false}
      />
    </GTProvider>
  );
}

it("shares only the checked range pointer with the selected authorized Bot", async () => {
  await page.viewport(360, 640);
  send.mockReset().mockResolvedValue({ _tag: "Success", value: { outcome: { kind: "success" } } });
  await using screen = await render(view(() => range));
  const ask = screen.getByRole("button", { name: "Ask in Main" });
  await expect.element(ask).toBeDisabled();
  await expect.element(screen.getByText("No diagnostic source for this file.")).toBeVisible();
  await expect
    .element(screen.getByRole("option", { name: "B", exact: true }))
    .not.toBeInTheDocument();
  await screen.getByRole("combobox").selectOptions("a");
  await expect.element(ask).toBeDisabled();
  await screen.getByRole("checkbox", { name: /Selected text/ }).click();
  await ask.click();
  await expect.element(screen.getByText(/Question accepted/)).toBeVisible();
  expect(send).toHaveBeenCalledTimes(1);
  const [environment, envelope] = send.mock.calls[0]!;
  expect(environment).toBe("local");
  expect(envelope.command).toBe("main.send");
  expect(envelope.payload).toEqual({
    botId: "a",
    text: expect.any(String),
    editorDisclosure: {
      projectId: "project",
      directory: "/project",
      relativePath: "note.ts",
      revision: { digest: "a".repeat(64), mtimeNs: "123", byteSize: 31 },
      includeName: false,
      diagnostics: false,
      selection: { from: 4, to: 10 },
    },
  });
});

it("does not reuse a changed selection", async () => {
  send.mockReset();
  await using screen = await render(view(() => null));
  await screen.getByRole("combobox").selectOptions("a");
  await screen.getByRole("checkbox", { name: /Selected text/ }).click();
  await screen.getByRole("button", { name: "Ask in Main" }).click();
  await expect.element(screen.getByText(/Selection changed/)).toBeVisible();
  expect(send).not.toHaveBeenCalled();
});

it("offers the material check for the exact thread and message in the accepted receipt", async () => {
  send.mockReset().mockResolvedValue({
    _tag: "Success",
    value: {
      outcome: {
        kind: "success",
        value: {
          botId: "a",
          conversationId: "conversation:a",
          bindingId: "binding:a",
          bindingGeneration: 1,
          projectId: "project",
          threadId: "thread:accepted",
          messageId: "message:accepted",
          snapshotId: "snapshot:accepted",
          steeredTargetRunId: null,
          bindingCreated: false,
        },
      },
    },
  });
  await using screen = await render(view(() => range));
  await screen.getByRole("combobox", { name: "Ask a Bot" }).selectOptions("a");
  await screen.getByRole("checkbox", { name: /Selected text/ }).click();
  await screen.getByRole("button", { name: "Ask in Main" }).click();
  await expect.element(screen.getByRole("button", { name: "Check shared material" })).toBeVisible();
});

const service = { name: "tasks.collect", major: 2 };

it("keeps built-in translation independent of installed tools", async () => {
  send.mockReset().mockResolvedValue({ _tag: "Success", value: { outcome: { kind: "success" } } });
  query.mockClear();
  await using screen = await render(view(() => range));
  await screen.getByRole("combobox", { name: "Ask a Bot" }).selectOptions("a");
  await screen.getByRole("checkbox", { name: /Selected text/ }).click();
  await screen.getByRole("checkbox", { name: /Extract Markdown headings/ }).click();
  await screen.getByRole("button", { name: "Ask in Main" }).click();
  await expect.element(screen.getByText(/Question accepted/)).toBeVisible();
  expect(query).not.toHaveBeenCalled();
  const disclosure = send.mock.calls[0]![1].payload.editorDisclosure;
  expect(disclosure.translateSelection).toBe(true);
  expect(disclosure.extractor).toBeUndefined();
  expect(disclosure.provider).toBeUndefined();
});

function installed(
  id: string,
  char: string,
  provides = service,
  requires?: typeof service,
): DocumentExtensionState {
  const digest = char.repeat(64);
  return {
    id,
    revision: 7,
    enabled: true,
    botIds: [BotId.make("a")],
    installedDigest: digest,
    releases: [
      {
        digest,
        title: id,
        version: "1.0.0",
        source: "local",
        withdrawn: false,
        provides,
        ...(requires ? { requires } : {}),
      },
    ],
  };
}
const summary = installed("demo.summary", "b", { name: "tasks.count", major: 1 }, service);
const provider = installed("demo.provider", "c");
const extractor = installed("demo.extractor", "d", { name: "document.extract", major: 1 });
function catalog(...extensions: DocumentExtensionState[]) {
  query.mockReturnValue({ isSuccess: true, data: { kind: "catalog", extensions } });
}
async function selectTool() {
  send.mockReset().mockResolvedValue({ _tag: "Success", value: { outcome: { kind: "success" } } });
  query.mockClear();
  const screen = await render(view(() => range));
  await screen.getByRole("combobox", { name: "Ask a Bot" }).selectOptions("a");
  await screen.getByRole("checkbox", { name: /Selected text/ }).click();
  expect(query).not.toHaveBeenCalled();
  await screen.getByRole("checkbox", { name: "Use an installed selection tool" }).click();
  return screen;
}
function choose(name: string, option: RegExp) {
  const select = page.getByRole("combobox", { name });
  return select.selectOptions(
    (select.getByRole("option", { name: option }).element() as HTMLOptionElement).value,
  );
}

it("pins both authorized services and never sends a generic tool output through the translator", async () => {
  catalog(
    summary,
    provider,
    extractor,
    installed("demo.indirect", "e", service, { name: "other.input", major: 1 }),
    installed("demo.wrong", "f", { ...service, major: 1 }),
    { ...installed("demo.disabled", "1"), enabled: false },
    { ...installed("demo.other", "2"), botIds: [BotId.make("c")] },
  );
  await using screen = await selectTool();
  const ask = screen.getByRole("button", { name: "Ask in Main" });
  await expect.element(ask).toBeDisabled();
  await expect
    .element(screen.getByRole("option", { name: /demo.disabled|demo.other/ }))
    .not.toBeInTheDocument();
  await choose("Selection tool", /demo.extractor/);
  await screen.getByRole("checkbox", { name: /Translate known error terms/ }).click();
  await choose("Selection tool", /demo.summary/);
  await expect
    .element(screen.getByRole("checkbox", { name: /Translate known error terms/ }))
    .not.toBeInTheDocument();
  const input = screen.getByRole("combobox", { name: "Input provider" });
  await expect.element(input).toHaveValue("");
  await expect
    .element(input.getByRole("option", { name: /demo.indirect|demo.wrong/ }))
    .not.toBeInTheDocument();
  await expect.element(ask).toBeDisabled();
  await choose("Input provider", /demo.provider/);
  await ask.click();
  await expect.element(screen.getByText(/Question accepted/)).toBeVisible();
  const disclosure = send.mock.calls[0]![1].payload.editorDisclosure;
  expect(disclosure.extractor).toEqual({
    id: summary.id,
    revision: 7,
    digest: summary.installedDigest,
  });
  expect(disclosure.provider).toEqual({
    id: provider.id,
    revision: 7,
    digest: provider.installedDigest,
  });
  expect(disclosure.translateSelection).toBeUndefined();
});

it("blocks raw fallback on provider revision change, authorization loss or missing catalog", async () => {
  catalog(summary, provider);
  await using screen = await selectTool();
  await choose("Selection tool", /demo.summary/);
  await choose("Input provider", /demo.provider/);
  const ask = screen.getByRole("button", { name: "Ask in Main" });
  await screen.getByRole("checkbox", { name: "File name" }).click();
  await expect.element(ask).toBeEnabled();
  catalog(summary, { ...provider, revision: 8 });
  await screen.rerender(view(() => range));
  await expect.element(ask).toBeDisabled();
  await expect.element(screen.getByText(/provider changed or lost access/)).toBeVisible();
  await choose("Input provider", /demo.provider/);
  catalog(summary, { ...provider, revision: 9, botIds: [] });
  await screen.rerender(view(() => range));
  await expect.element(ask).toBeDisabled();
  await expect.element(screen.getByText(/needs an authorized direct provider/)).toBeVisible();
  catalog({ ...summary, botIds: [] }, provider);
  await screen.rerender(view(() => range));
  await expect.element(screen.getByText(/chosen tool changed or lost access/)).toBeVisible();
  await expect.element(ask).toBeDisabled();
  query.mockReturnValue({ isSuccess: false });
  await screen.rerender(view(() => range));
  await expect.element(screen.getByText("Installed extensions unavailable")).toBeVisible();
  await expect.element(ask).toBeDisabled();
  expect(send).not.toHaveBeenCalled();
});

it("clears disclosure on Bot switch and offers translation only for document.extract v1", async () => {
  catalog(extractor, installed("demo.future", "3", { name: "document.extract", major: 2 }));
  await using screen = await selectTool();
  await choose("Selection tool", /demo.future/);
  await expect
    .element(screen.getByRole("checkbox", { name: /Translate known error terms/ }))
    .not.toBeInTheDocument();
  await choose("Selection tool", /demo.extractor/);
  await screen.getByRole("checkbox", { name: /Translate known error terms/ }).click();
  const recipient = screen.getByRole("combobox", { name: "Ask a Bot" });
  await recipient.selectOptions("c");
  const ask = screen.getByRole("button", { name: "Ask in Main" });
  await expect.element(ask).toBeDisabled();
  await screen.getByRole("checkbox", { name: /Selected text/ }).click();
  await screen.getByRole("checkbox", { name: "Use an installed selection tool" }).click();
  await expect.element(screen.getByText(/No enabled tools/)).toBeVisible();
  await expect.element(ask).toBeDisabled();
  await recipient.selectOptions("a");
  await screen.getByRole("checkbox", { name: /Selected text/ }).click();
  await screen.getByRole("checkbox", { name: "Use an installed selection tool" }).click();
  await choose("Selection tool", /demo.extractor/);
  await screen.getByRole("checkbox", { name: /Translate known error terms/ }).click();
  await ask.click();
  await expect.element(screen.getByText(/Question accepted/)).toBeVisible();
  const disclosure = send.mock.calls[0]![1].payload.editorDisclosure;
  expect(disclosure.translateSelection).toBe(true);
  expect(disclosure.extractor).toEqual({
    id: extractor.id,
    revision: 7,
    digest: extractor.installedDigest,
  });
  expect(disclosure.provider).toBeUndefined();
});

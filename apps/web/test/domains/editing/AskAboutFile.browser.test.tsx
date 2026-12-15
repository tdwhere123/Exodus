import { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../render";
import { AskAboutFile } from "~/domains/editing/observation/AskAboutFile";
import "~/index.css";

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("~/environments/exodus", () => ({
  useExodusDomainProjection: () => ({
    status: "ready",
    state: {
      bots: {
        a: { botId: "a", name: "A", lifecycle: "active" },
        b: { botId: "b", name: "B", lifecycle: "active" },
      },
      grants: {
        a: { projectId: "project", botId: "a", status: "active" },
        b: { projectId: "project", botId: "b", status: "revoked" },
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

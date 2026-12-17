import { connectorCatalog } from "~/domains/settings/extensions/connectorCatalog";
import { BotId, RequestId, RunId } from "@exodus/contracts/protocol/identity";
import type { ExternalMcpServer } from "@exodus/contracts/protocol/mcp";
import { GTProvider, initializeGT } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { ExternalMcpSection } from "~/domains/work/automation/sources/ExternalMcpSettings";
import { render } from "../../../../render";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });
const botA = { botId: BotId.make("bot-a"), name: "Rose" };
const botB = { botId: BotId.make("bot-b"), name: "Art" };
const service: ExternalMcpServer = {
  name: "Books",
  endpoint: "https://books.example/mcp",
  serverId: "books",
  version: 2,
  credentialProvider: null,
  state: "available",
  checkedAt: "2026-12-13T12:00:00.000Z",
  validUntil: "2026-12-13T12:15:00.000Z",
  tools: ["find", "open"],
  grants: [{ botId: botA.botId, tools: ["find"] }],
};
function view(
  servers: readonly ExternalMcpServer[],
  edit: () => Promise<boolean>,
  preset?: { name: string; endpoint: string },
) {
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <ExternalMcpSection
        servers={servers}
        preset={preset}
        bots={[botA, botB]}
        sources={[]}
        busy={false}
        error={null}
        edit={edit}
        refresh={vi.fn()}
      />
    </GTProvider>
  );
}
describe("External MCP service settings", () => {
  it("saves an anonymous HTTPS endpoint without automatically contacting it", async () => {
    const edit = vi.fn(async () => true);
    await using _screen = await render(view([], edit));
    await page.getByRole("button", { name: "Add service" }).click();
    await page.getByLabelText("Service name").fill(service.name);
    const endpoint = page.getByLabelText("MCP endpoint");
    const save = page.getByRole("button", { name: "Save service" });
    await endpoint.fill(service.endpoint + "?q=one");
    await expect.element(save).toBeDisabled();
    await endpoint.fill(service.endpoint);
    await save.click();
    expect(edit.mock.calls).toEqual([
      [
        undefined,
        { kind: "configure", name: service.name, endpoint: service.endpoint, credential: null },
      ],
    ]);
  });
  it("a grant on one Bot does not select another, and grants reflect Host readback only", async () => {
    const edit = vi.fn(async () => true);
    await using _screen = await render(view([service], edit));
    const select = page.getByRole("combobox", { name: "MCP tool permissions for Books" });
    await expect.element(page.getByRole("checkbox")).not.toBeInTheDocument();
    await select.click();
    await page.getByRole("option", { name: botA.name }).click();
    const find = page.getByRole("checkbox", { name: "find" });
    await expect.element(find).toBeChecked();
    await select.click();
    await page.getByRole("option", { name: botB.name }).click();
    await expect.element(find).not.toBeChecked();
    await find.click();
    expect(edit).toHaveBeenCalledWith(service, {
      delegatedWorkers: false,
      automation: false,
      kind: "grant",
      botId: botB.botId,
      tools: ["find"],
    });
    await expect.element(find).not.toBeChecked();
  });
  it("requires an explicit check after expiry and hides stale tools", async () => {
    const edit = vi.fn(async () => true);
    const expired = { ...service, state: "expired" as const };
    await using _screen = await render(view([expired], edit));
    await expect.element(page.getByText("Discovery expired · check again")).toBeVisible();
    await expect.element(page.getByText("find", { exact: true })).not.toBeInTheDocument();
    expect(edit).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Check service" }).click();
    expect(edit.mock.calls).toEqual([[expired, { kind: "check" }]]);
  });
});
it("decides only the displayed call using the Host request ID and preserves task scope on tool changes", async () => {
  const requestId = RequestId.make("suspended-call");
  const grant = {
    botId: botA.botId,
    tools: ["find"],
    delegatedWorkers: false,
    automation: true,
    askEveryTime: true,
  };
  const current = {
    ...service,
    grants: [grant],
    pendingCalls: [
      {
        requestId,
        botId: botA.botId,
        caller: "automation" as const,
        runId: RunId.make("run"),
        tool: "find",
        argumentsJson: '{"title":"reading"}',
        expiresAt: "2099-01-01T00:00:00Z",
      },
    ],
  };
  const edit = vi.fn(async () => true);
  await using screen = await render(view([current], edit));
  await expect.element(screen.getByText('{"title":"reading"}')).toBeVisible();
  await screen.getByRole("button", { name: "Allow once" }).click();
  expect(edit).toHaveBeenCalledExactlyOnceWith(
    current,
    { kind: "decideCall", approve: true },
    requestId,
  );
  await screen.getByRole("combobox", { name: "MCP tool permissions for Books" }).click();
  await page.getByRole("option", { name: botA.name }).click();
  await expect
    .element(screen.getByRole("checkbox", { name: "Delegated Workers" }))
    .not.toBeChecked();
  await screen.getByRole("checkbox", { name: "open" }).click();
  expect(edit).toHaveBeenLastCalledWith(current, {
    ...grant,
    kind: "grant",
    tools: ["find", "open"],
  });
});
it("prefills the official service without saving or showing unrelated services and finds it again by endpoint", async () => {
  const edit = vi.fn(async () => true);
  const github = connectorCatalog.find((item) => item.id === "github")!;
  expect(new Set(connectorCatalog.map((item) => item.endpoint)).size).toBe(connectorCatalog.length);
  await using screen = await render(view([service], edit, github));
  await screen.getByRole("button", { name: "Configure connection" }).click();
  await expect
    .element(screen.getByLabelText("MCP endpoint"))
    .toHaveValue("https://api.githubcopilot.com/mcp/");
  await expect.element(screen.getByLabelText("Service name")).toHaveValue("GitHub");
  await expect.element(screen.getByText("Books", { exact: true })).not.toBeInTheDocument();
  expect(edit).not.toHaveBeenCalled();
  await screen.rerender(
    view(
      [service, { ...service, serverId: "git", name: "My connection", endpoint: github.endpoint }],
      edit,
      github,
    ),
  );
  await expect.element(screen.getByText("My connection", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Configure connection" }))
    .not.toBeInTheDocument();
});

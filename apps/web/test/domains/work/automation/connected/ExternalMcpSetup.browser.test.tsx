import { ProjectId } from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { ExternalMcpSetup } from "~/domains/work/automation/sources/ExternalMcpSetup";
import { render } from "../../../../render";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });
const project = {
  id: ProjectId.make("project-a"),
  title: "Workspace",
  workspaceRoot: "/tmp/project",
};
function view(configure: (draft: unknown) => Promise<boolean>) {
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <ExternalMcpSetup projects={[project]} disabled={false} configure={configure} />
    </GTProvider>
  );
}
describe("MCP configuration preview", () => {
  it("requires preview and individual confirmation without checking or granting", async () => {
    const configure = vi.fn(async () => true);
    await using _screen = await render(view(configure));
    await page
      .getByLabelText("MCP configuration JSON")
      .fill(JSON.stringify({ mcpServers: { docs: { url: "https://docs.example/mcp" } } }));
    expect(configure).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Preview import", exact: true }).click();
    expect(configure).not.toHaveBeenCalled();
    await expect.element(page.getByLabelText("MCP configuration JSON")).toHaveValue("");
    await expect.element(page.getByText("https://docs.example", { exact: false })).toBeVisible();
    await page.getByRole("button", { name: "Confirm configuration" }).click();
    expect(configure.mock.calls).toEqual([
      [
        {
          serverId: "docs",
          expectedVersion: 0,
          change: {
            kind: "configure",
            name: "docs",
            endpoint: "https://docs.example/mcp",
            credential: null,
          },
        },
      ],
    ]);
    await expect
      .element(page.getByRole("button", { name: "Confirm configuration" }))
      .toBeDisabled();
  });
  it("does not expose blocked names or credentials and permits retry after rejection", async () => {
    const configure = vi.fn(async () => false);
    await using _screen = await render(view(configure));
    await page.getByLabelText("MCP configuration JSON").fill(
      JSON.stringify({
        mcpServers: {
          "secret-name": {
            url: "https://example.test",
            headers: { Authorization: "private-token" },
          },
          docs: { url: "https://docs.example/mcp" },
        },
      }),
    );
    await page.getByRole("button", { name: "Preview import", exact: true }).click();
    await expect.element(page.getByText("secret-name", { exact: true })).not.toBeInTheDocument();
    await expect.element(page.getByText("private-token", { exact: true })).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Confirm configuration" }).click();
    await expect.element(page.getByRole("button", { name: "Confirm configuration" })).toBeEnabled();
    expect(configure).toHaveBeenCalledTimes(1);
  });
  it("previews project CodeGraph and confirms only the host-owned configuration", async () => {
    const configure = vi.fn(async () => true);
    await using _screen = await render(view(configure));
    await expect
      .element(page.getByRole("button", { name: "Preview project CodeGraph" }))
      .toBeDisabled();
    await page.getByRole("combobox", { name: "Project for CodeGraph" }).click();
    await page.getByRole("option", { name: "Workspace", exact: true }).click();
    await page.getByRole("button", { name: "Preview project CodeGraph" }).click();
    expect(configure).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Confirm configuration" }).click();
    expect(configure.mock.calls).toEqual([
      [
        {
          serverId: "codegraph",
          expectedVersion: 0,
          change: { kind: "configureCodeGraph", name: "codegraph", projectId: project.id },
        },
      ],
    ]);
  });
  it("blocks unmanaged commands without executing configuration", async () => {
    const configure = vi.fn(async () => true);
    await using _screen = await render(view(configure));
    await page
      .getByLabelText("MCP configuration JSON")
      .fill('{"mcpServers":{"shell":{"command":"sh","args":["-c","echo private-token"]}}}');
    await page.getByRole("button", { name: "Preview import", exact: true }).click();
    await expect
      .element(page.getByRole("button", { name: "Confirm configuration" }))
      .not.toBeInTheDocument();
    expect(configure).not.toHaveBeenCalled();
  });
});

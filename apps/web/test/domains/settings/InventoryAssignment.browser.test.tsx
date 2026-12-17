import { BotId } from "@exodus/contracts/protocol/identity";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../render";
import { InventoryAssignment } from "~/domains/settings/extensions/InventoryAssignment";
import { McpAssignmentRow } from "~/domains/settings/extensions/ExtensionInventory";
import { ExtensionAudience } from "~/domains/settings/extensions/ExtensionAudience";
import "~/index.css";
import "~/domains/settings/view-catalog/workspaceViewDirectory.css";

const bots = Array.from({ length: 32 }, (_, index) => ({
  botId: BotId.make("bot-" + index),
  name: "Partner " + index,
}));
it("keeps a long portrait list on one line and grants only the selected MCP tools after a local drop", async () => {
  const assign = vi.fn(async () => true);
  const select = vi.fn();
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <div style={{ width: 380 }}>
        <InventoryAssignment bots={bots} selected={null} select={select}>
          <ul>
            <McpAssignmentRow
              bots={bots}
              service={{
                name: "CodeGraph",
                serverId: "graph",
                endpoint: "https://example.org/mcp",
                version: 1,
                state: "available",
                status: "Ready",
                toolCount: 2,
                tools: ["codegraph_explore", "another_tool"],
                botIds: [],
                assign,
              }}
              onOpen={vi.fn()}
            />
          </ul>
        </InventoryAssignment>
      </div>
    </GTProvider>,
    { router: false },
  );
  const track = screen.container.querySelector<HTMLElement>("[data-portrait-scroll]")!;
  expect(track.scrollWidth).toBeGreaterThan(track.clientWidth);
  const first = screen.getByRole("button", { name: "Partner 0", exact: true });
  await first.click();
  expect(select).toHaveBeenCalledWith("bot-0");
  const target = screen.getByRole("button", { name: /CodeGraph/ });
  const dataTransfer = new DataTransfer();
  const fire = (element: Element, type: string) =>
    element.dispatchEvent(new DragEvent(type, { dataTransfer, cancelable: true, bubbles: true }));
  dataTransfer.setData("application/x-exodus-inventory-bot", "bot-0");
  fire(target.element(), "drop");
  expect(screen.container.querySelector("fieldset")).toBeNull();
  fire(first.element(), "dragstart");
  await expect.poll(() => target.element().hasAttribute("data-drop-ready")).toBe(true);
  fire(target.element(), "drop");
  const confirm = screen.getByRole("button", { name: "Allow selected tools" });
  await expect.element(confirm).toBeDisabled();
  await screen.getByText("codegraph_explore").click();
  expect(assign).not.toHaveBeenCalled();
  await confirm.click();
  expect(assign).toHaveBeenCalledExactlyOnceWith("bot-0", ["codegraph_explore"]);
  await screen.getByRole("button", { name: "Next Bots" }).click();
  await expect.poll(() => track.scrollLeft).toBeGreaterThan(0);
});
it("keeps the detailed assignment view compact for large groups", async () => {
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <div style={{ width: 340 }}>
        <ExtensionAudience
          title="do-it-core"
          bots={bots}
          active={[]}
          disabled={false}
          onChange={vi.fn()}
        />
      </div>
    </GTProvider>,
    { router: false },
  );
  const strip = screen.container.querySelector<HTMLElement>("[data-portrait-scroll]")!;
  expect(strip.scrollWidth).toBeGreaterThan(strip.clientWidth);
  expect(strip.clientWidth).toBeLessThanOrEqual(340);
  expect(strip.clientHeight).toBeLessThan(105);
});

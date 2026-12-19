import { expect, it } from "vite-plus/test";

import { resolveExodusHtmlRenderTheme } from "~/domains/conversation/html-frame/HtmlRenderFrame";
import { swatchProps } from "~/appearance/deskPalette";
import { render } from "../../../../render";
import "~/index.css";
import "~/shell/workspaceAppearance.css";

it("resolves HTML colors from its current reading surface instead of the outer workspace", async () => {
  await using screen = await render(
    <div {...swatchProps("light", "grove")} data-ex-desktop="">
      <div data-ex-activity-column="">
        <div data-slot="conversation-timeline">
          <div data-testid="frame-host" />
        </div>
      </div>
    </div>,
    { router: false },
  );
  const host = screen.getByTestId("frame-host").element();
  const shell = screen.container.querySelector("[data-exodus-shell]")!;
  const outer = getComputedStyle(shell).getPropertyValue("--ex-canvas");
  const local = getComputedStyle(host).getPropertyValue("--ex-canvas");
  expect(local).not.toBe(outer);
  expect(resolveExodusHtmlRenderTheme(host).variables?.["--background"]).toBe(local.trim());
  const paper = host.parentElement!;
  paper.style.setProperty("--ex-canvas", "var(--ex-rail)");
  const changed = getComputedStyle(host).getPropertyValue("--ex-canvas");
  expect(changed).not.toBe(local);
  expect(resolveExodusHtmlRenderTheme(host).variables?.["--background"]).toBe(changed.trim());
});

import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { DesktopWindowShell } from "~/shell/DesktopWindowShell";
import { defaultSpaceStore } from "~/space/spaceStore";
import { DockContextMenu } from "~/space/dock/DockContextMenu";
import { render } from "../render";

vi.mock("~/environments/exodus", async (original) => ({
  ...(await original<object>()),
  useExodusDomainProjection: () => ({ state: { conversations: {} } }),
}));
vi.mock("~/domains/interaction/selection/InlineSelectionHost", () => ({
  InlineSelectionHost: () => null,
}));
vi.mock("~/domains/interaction/composer/ConnectedExodusComposer", () => ({
  ConnectedExodusComposer: ({ ephemeralFloat }: { ephemeralFloat?: boolean }) =>
    ephemeralFloat ? <textarea data-slot="composer-input" aria-label="Quick draft" /> : null,
}));

it("keeps the standalone editor available after the placement shortcut and native refocus", async () => {
  const previous = defaultSpaceStore.getSnapshot();
  await using screen = await render(<DesktopWindowShell mode={{ kind: "quick-composer" }} />, {
    router: false,
  });
  const input = screen.getByRole("textbox", { name: "Quick draft" });
  await input.fill("unsubmitted");
  await userEvent.keyboard("{Control>}{Shift>}u{/Shift}{/Control}");
  await expect
    .element(screen.getByRole("button", { name: "Dock composer" }))
    .not.toBeInTheDocument();
  await expect.element(input).toBeVisible();
  (input.element() as HTMLTextAreaElement).blur();
  window.dispatchEvent(new Event("focus"));
  await expect.element(input).toHaveFocus();
  await expect.element(input).toHaveValue("unsubmitted");
  expect(defaultSpaceStore.getSnapshot()).toBe(previous);
});

it("opens a resource tab through the native shell", async () => {
  const command = vi.fn().mockResolvedValue(true);
  vi.stubGlobal("desktopShell", { command });
  try {
    const resource = { kind: "terminal", terminalId: "term-1" } as const;
    await using _screen = await render(
      <DockContextMenu
        x={100}
        y={100}
        actions={[]}
        resource={resource}
        onSelect={vi.fn()}
        onClose={vi.fn()}
      />,
      { router: false },
    );
    await page.getByRole("menuitem", { name: "Open in new window" }).click();
    expect(command).toHaveBeenCalledWith({
      action: "open-popout",
      resource: JSON.stringify(resource),
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

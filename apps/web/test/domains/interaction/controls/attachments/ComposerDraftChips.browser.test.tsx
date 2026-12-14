import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { ExodusComposer } from "~/domains/interaction/composer/ExodusComposerView";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { act, render } from "../../../../render";
import {
  CONV_MAIN,
  CONV_FORK,
  MAIN_TARGET,
  FORK_TARGET,
  PROJECT_ONE,
  makeMemoryStorage,
} from "../../composer/composer.test-fixtures";

it("restores writing focus and ends the last attachment without leaving a phantom control", async () => {
  const store = createInteractionTargetStore({ storage: makeMemoryStorage() });
  await using screen = await render(<ExodusComposer target={MAIN_TARGET} store={store} />, {
    router: false,
  });
  const editor = screen.getByRole("textbox"),
    wrapper = screen.container.querySelector<HTMLElement>('[data-slot="composer-chip-region"]')!;
  await editor.fill("Keep writing here");
  expect(wrapper.inert).toBe(true);
  expect(wrapper.getBoundingClientRect().height).toBe(0);
  await act(async () => {
    store.addDraftAttachment(CONV_MAIN, {
      id: "outline-file",
      name: "Outline.md",
      mimeType: "text/markdown",
      sizeBytes: 32,
    });
  });
  await expect.poll(() => wrapper.getBoundingClientRect().height).toBeGreaterThan(0);
  await screen.getByRole("button", { name: "Preview Outline.md" }).click();
  await expect.element(page.getByText("text/markdown · 32 B")).toBeVisible();
  expect(store.getDraft(CONV_MAIN)?.attachments).toHaveLength(1);
  await userEvent.keyboard("{Escape}");
  const button = screen.getByRole("button", { name: "Remove attachment Outline.md" });
  await expect.element(button).toBeVisible();
  (button.element() as HTMLButtonElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(editor).toHaveFocus();
  await expect.element(editor).toHaveValue("Keep writing here");
  expect(wrapper.inert).toBe(true);
  await expect.poll(() => wrapper.getBoundingClientRect().height).toBe(0);
  await expect.element(button).not.toBeInTheDocument();
});

it("inspects a captured quote and explicitly opens its original project without deleting, sending or retargeting", async () => {
  const store = createInteractionTargetStore({ storage: makeMemoryStorage() });
  const onOpenSelection = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
  const onDispatchEnvelope = vi.fn();
  const selection = {
    resource: { kind: "file" as const, projectId: PROJECT_ONE, path: "src/编辑器/index.ts" },
    label: "index.ts",
    excerpt: "Read this captured passage",
    range: { startLine: 24, endLine: 31 },
  };
  store.setDraftText(CONV_MAIN, "Keep this");
  store.setDraftSelection(CONV_MAIN, selection);
  store.setDraftText(CONV_FORK, "A different draft");
  const editor = (target: typeof MAIN_TARGET | typeof FORK_TARGET) => (
    <div style={{ width: 320 }}>
      <ExodusComposer
        target={target}
        store={store}
        onOpenSelection={onOpenSelection}
        onDispatchEnvelope={onDispatchEnvelope}
      />
    </div>
  );
  await using screen = await render(editor(MAIN_TARGET), { router: false });
  const preview = screen.getByRole("button", { name: "Preview index.ts L24-31" });
  await preview.click();
  await expect.element(page.getByText(selection.excerpt)).toBeVisible();
  await expect.element(page.getByText(selection.resource.path)).toBeVisible();
  expect(onOpenSelection).not.toHaveBeenCalled();
  await screen.rerender(editor(FORK_TARGET));
  await expect.element(page.getByText(selection.excerpt)).not.toBeInTheDocument();
  await expect.element(screen.getByRole("textbox")).toHaveValue("A different draft");
  await screen.rerender(editor(MAIN_TARGET));
  await preview.click();
  const open = page.getByRole("button", { name: "Open current file" });
  await open.click();
  await expect.element(page.getByText("Preview unavailable")).toBeVisible();
  await open.click();
  expect(onOpenSelection).toHaveBeenCalledWith(selection);
  await expect.element(open).not.toBeInTheDocument();
  expect(store.getDraft(CONV_MAIN)?.selection).toEqual(selection);
  const remove = screen.getByRole("button", { name: "Remove selection index.ts L24-31" });
  await remove.click();
  await expect.element(screen.getByRole("textbox")).toHaveFocus();
  await expect.element(screen.getByRole("textbox")).toHaveValue("Keep this");
  expect(store.getDraft(CONV_MAIN)?.selection).toBeNull();
  expect(store.getDraft(CONV_FORK)?.text).toBe("A different draft");
  expect(onDispatchEnvelope).not.toHaveBeenCalled();
});

it("retains the commit identity when opening a draft diff", async () => {
  const store = createInteractionTargetStore({ storage: makeMemoryStorage() });
  const selection = {
    resource: {
      kind: "diff" as const,
      projectId: PROJECT_ONE,
      scope: { kind: "commit" as const, commitSha: "a".repeat(40) },
    },
    label: "aaaaaaa · index.ts",
    excerpt: "src/index.ts",
  };
  store.setDraftSelection(CONV_MAIN, selection);
  const onOpenSelection = vi.fn(() => true);
  await using screen = await render(
    <ExodusComposer store={store} target={MAIN_TARGET} onOpenSelection={onOpenSelection} />,
    { router: false },
  );
  await screen.getByRole("button", { name: "Preview aaaaaaa · index.ts" }).click();
  await expect.element(page.getByText(selection.resource.scope.commitSha)).toBeVisible();
  await page.getByRole("button", { name: "Open diff" }).click();
  expect(onOpenSelection).toHaveBeenCalledWith(selection);
  expect(store.getDraft(CONV_MAIN)?.selection).toEqual(selection);
});

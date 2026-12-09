import { RichComponentId, type RichSpecSheetComponent } from "@exodus/contracts/content";
import { GTProvider } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { RichSpecSheetCard } from "~/domains/conversation/rich-content/display/RichSpecSheetCard";
import { toastManager } from "~/ui/layout/toast";

import { act, render } from "../../../../render";

const component: RichSpecSheetComponent = {
  kind: "spec_sheet",
  componentId: RichComponentId.make("clipboard-spec"),
  title: "Runtime profile",
  items: [
    { itemId: "mode#2", label: "Edition", value: "stable", copyable: true },
    { itemId: "mode", label: "Region", value: "local" },
    { itemId: "mode", label: "Enabled", value: true, copyable: true },
    { label: "Fallback", value: null, copyable: true },
  ],
};

const COPY_FAILURE = { type: "error", title: "Failed to copy text to the clipboard." };

function renderSheet() {
  return render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <div style={{ width: 320 }}>
        <button type="button">Before specifications</button>
        <RichSpecSheetCard component={component} />
      </div>
    </GTProvider>,
  );
}

function stubClipboard(value: { writeText: (text: string) => Promise<void> } | undefined) {
  const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value });
  return {
    [Symbol.dispose]() {
      if (original) Object.defineProperty(navigator, "clipboard", original);
      else Reflect.deleteProperty(navigator, "clipboard");
    },
  };
}

describe("RichSpecSheetCard clipboard", () => {
  it("keeps keyboard focus, reports rejection honestly and confirms only a successful retry", async () => {
    const first = Promise.withResolvers<void>();
    const retry = Promise.withResolvers<void>();
    const writeText = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise);
    using _clipboard = stubClipboard({ writeText });
    using toast = vi.spyOn(toastManager, "add").mockReturnValue("clipboard-notice");
    await using screen = await renderSheet();

    await screen.getByRole("button", { name: "Before specifications" }).click();
    await userEvent.tab();
    const edition = screen.getByRole("button", { name: "Copy Edition" });
    await expect.element(edition).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("stable"));
    await expect.element(edition).not.toHaveAttribute("data-copied");
    expect(toast).not.toHaveBeenCalled();

    await act(() => first.reject(new Error("rejected by clipboard")));
    await vi.waitFor(() => expect(toast).toHaveBeenCalledExactlyOnceWith(COPY_FAILURE));
    await expect.element(edition).not.toHaveAttribute("data-copied");
    await expect.element(edition).toHaveFocus();

    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
    await expect.element(edition).not.toHaveAttribute("data-copied");
    await act(() => retry.resolve());
    const copied = screen.getByRole("button", { name: "Copied Edition" });
    await expect.element(copied).toHaveAttribute("data-copied", "true");
    await expect.element(copied).toHaveFocus();
    await expect
      .element(screen.getByRole("button", { name: "Copy Enabled" }))
      .not.toHaveAttribute("data-copied");
    await expect
      .element(screen.getByRole("button", { name: "Copy Fallback" }))
      .not.toBeInTheDocument();
  });

  it("does not start a second write until the first settles, then another row can copy", async () => {
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    const writeText = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    using _clipboard = stubClipboard({ writeText });
    using toast = vi.spyOn(toastManager, "add").mockReturnValue("clipboard-notice");
    await using screen = await renderSheet();

    const edition = screen.getByRole("button", { name: "Copy Edition" });
    const enabled = screen.getByRole("button", { name: "Copy Enabled" });
    await edition.click();
    await expect.element(edition).toHaveAttribute("aria-busy", "true");
    await expect.element(enabled).toHaveAttribute("aria-disabled", "true");
    await userEvent.tab();
    await expect.element(enabled).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(writeText.mock.calls).toEqual([["stable"]]);
    await expect.element(edition).not.toHaveAttribute("data-copied");
    await expect.element(enabled).not.toHaveAttribute("data-copied");

    await act(() => first.resolve());
    const copiedEdition = screen.getByRole("button", { name: "Copied Edition" });
    await expect.element(copiedEdition).toHaveAttribute("data-copied", "true");
    await expect.element(enabled).not.toHaveAttribute("aria-disabled");
    await expect.element(enabled).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(writeText.mock.calls).toEqual([["stable"], ["true"]]));
    await expect.element(edition).not.toHaveAttribute("data-copied");
    await expect.element(enabled).not.toHaveAttribute("data-copied");

    await act(() => second.resolve());
    const copiedEnabled = screen.getByRole("button", { name: "Copied Enabled" });
    await expect.element(copiedEnabled).toHaveAttribute("data-copied", "true");
    await expect.element(copiedEnabled).not.toHaveAttribute("aria-busy");
    await expect.element(edition).not.toHaveAttribute("data-copied");
    expect(toast).not.toHaveBeenCalled();
  });

  it("reports failure when the clipboard API is unavailable and the local fallback fails", async () => {
    using _clipboard = stubClipboard(undefined);
    using execCommand = vi.spyOn(document, "execCommand").mockReturnValue(false);
    using toast = vi.spyOn(toastManager, "add").mockReturnValue("clipboard-notice");
    await using screen = await renderSheet();

    const edition = screen.getByRole("button", { name: "Copy Edition" });
    await edition.click();
    expect(execCommand).toHaveBeenCalledExactlyOnceWith("copy");
    await vi.waitFor(() => expect(toast).toHaveBeenCalledExactlyOnceWith(COPY_FAILURE));
    await expect.element(edition).not.toHaveAttribute("data-copied");
    await expect.element(edition).toHaveFocus();
  });
});

import { GTProvider, initializeGT } from "gt-react";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import { FileWriterBanner } from "./FileWriterBanner";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function banner(props: ComponentProps<typeof FileWriterBanner>) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <FileWriterBanner {...props} />
    </GTProvider>,
  );
}

describe("file writer banner", () => {
  const writer = {
    kind: "worker",
    name: "Sort contacts",
    responsibleBotPortraitSrc: "/jun.webp",
    responsibleBotName: "Jun",
  } as const;
  it("presents the active Worker and available editor actions", () => {
    const html = banner({
      activeWriter: writer,
      onStopWriter: vi.fn(),
      onUnlockEditing: vi.fn(),
      onBringToConversation: vi.fn(),
    });
    expect(html).toContain('data-running="true"');
    expect(html).toContain('src="/jun.webp"');
    for (const label of [
      "Sort contacts is editing this file · Read-only",
      "Stop",
      "Edit anyway",
      "Reference in chat",
    ])
      expect(html).toContain(label);
    expect(html).not.toContain("Re-lock");
  });
  it("reflects confirmed unlock state for a Bot and exposes re-lock", () => {
    const html = banner({
      activeWriter: { kind: "bot", name: "Jun", portraitSrc: "/jun.webp" },
      editingUnlocked: true,
      onRelockEditing: vi.fn(),
    });
    expect(html).toContain('data-slot="file-writer-portrait"');
    expect(html).toContain("Editing unlocked");
    expect(html).toContain("Re-lock");
    expect(html).not.toContain("Edit anyway");
  });
  it("prioritizes the disk conflict and keeps all three resolution choices separate", () => {
    const html = banner({
      conflict: { summary: "README.md" },
      activeWriter: writer,
      onCompareDiff: vi.fn(),
      onReloadFile: vi.fn(),
      onOverwriteFile: vi.fn(),
      onBringToConversation: vi.fn(),
    });
    for (const label of [
      "File changed on disk",
      "README.md",
      "Compare diff",
      "Reload latest",
      "Overwrite",
      "Reference in chat",
    ])
      expect(html).toContain(label);
    expect(html).not.toContain("Read-only");
  });
  it("only shows a reference action for an idle file when supplied", () => {
    expect(banner({})).toBe("");
    const reference = banner({ onBringToConversation: vi.fn() });
    expect(reference).toContain("Reference in chat");
    expect(reference).not.toContain("Read-only");
  });
});

import { parseBotLook } from "@exodus/contracts/bot";
import { resolvePaintedPortrait } from "~/assets/avatars/painted/portraitFramePack";
import { GTProvider, initializeGT } from "gt-react";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import { getNeighborAvatarById } from "~/assets/avatars/avatarCatalog";
import { ActiveWriterVeil } from "~/domains/files/writer-status/ActiveWriterVeil";
import { FileWriterBanner } from "~/domains/files/writer-status/FileWriterBanner";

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
      hideActiveWriterRow: true,
      onRelockEditing: vi.fn(),
    });
    expect(html).toContain('data-slot="file-writer-portrait"');
    expect(html).toContain("Editing unlocked");
    expect(html).toContain("Re-lock");
    expect(html).not.toContain("Edit anyway");
  });
  it.each(["lan", "look1:ren:1201151"])("resolves the file lease's Bot avatar %s", (avatar) => {
    const html = banner({ activeWriter: { kind: "bot", name: "Jun", portraitSrc: avatar } });
    const src = getNeighborAvatarById(avatar)!.headshot.src;
    expect(html).toContain('data-slot="file-writer-portrait"');
    expect(html).toContain('data-slot="portrait-stage"');
    expect(html).toContain("width:18px;height:18px");
    const painted = resolvePaintedPortrait(parseBotLook(avatar)!);
    if (painted) {
      expect(html).toContain('data-portrait-pack="painted-static"');
      expect(html).toContain(painted.artSrc);
      expect(html).toContain('data-slot="painted-portrait-canvas"');
    } else {
      expect(html).toContain(`src="${src}"`);
    }
    expect(html).not.toContain(`src="${avatar}"`);
  });
  it("prioritizes the disk conflict and keeps all three resolution choices separate", () => {
    const html = banner({
      conflict: { summary: "README.md" },
      hideActiveWriterRow: true,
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

  it("removes the duplicated writer row while retaining a reference action", () => {
    expect(banner({ activeWriter: writer, hideActiveWriterRow: true })).toBe("");
    const html = banner({
      activeWriter: writer,
      hideActiveWriterRow: true,
      onBringToConversation: vi.fn(),
    });
    expect(html).toContain("Reference in chat");
    expect(html).not.toContain("is editing this file");
  });
});

describe("active writer veil", () => {
  function veil(props: ComponentProps<typeof ActiveWriterVeil>) {
    return renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ActiveWriterVeil {...props} />
      </GTProvider>,
    );
  }

  it("renders nothing when inactive and shows the active Bot with available actions", () => {
    const writer = { kind: "bot", name: "Mira", portraitSrc: "/mira.webp" } as const;
    expect(veil({ active: false, writer })).toBe("");
    const html = veil({ active: true, writer, onStopWriter: vi.fn(), onUnlockEditing: vi.fn() });
    expect(html).toContain('data-slot="file-writer-portrait"');
    expect(html).toContain('src="/mira.webp"');
    expect(html).toContain("Mira is editing this file");
    expect(html).toContain(">Stop</button>");
    expect(html).toContain(">Edit anyway</button>");
  });

  it("distinguishes a running Worker's avatar from its responsible Bot and hides unavailable actions", () => {
    const html = veil({
      active: true,
      writer: { kind: "worker", name: "Indexer", responsibleBotPortraitSrc: "/mira.webp" },
    });
    expect(html).toContain('data-running="true"');
    expect(html).toContain('src="/mira.webp"');
    expect(html).toContain("Indexer is editing this file");
    expect(html).not.toContain("<button");
  });
});

import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import { BotConfigModal } from "./BotConfigModal";
import { CreateBotModal } from "./CreateBotModal";
import { CreateRoomModal } from "./CreateRoomModal";
import type { BotConfigModalProps } from "./botConfigTypes";

// Inspect dialog content during server rendering, where the portal has no mount point.
vi.mock("~/ui/overlays/dialog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/ui/overlays/dialog")>();
  return {
    ...actual,
    DialogPopup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  };
});
initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });
function render(node: ReactNode) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}
const doc = {
  body: "Ask before dispatching work.",
  revision: "r3",
  updatedLabel: "Yesterday",
  hasPrevious: true,
  history: [{ id: "r2", label: "Earlier agreement", content: "Review the task first." }],
};
const settings: BotConfigModalProps = {
  open: true,
  onOpenChange: vi.fn(),
  bot: {
    id: "ada",
    displayName: "Ada",
    avatarId: "ada",
    modelReady: false,
    modelId: null,
    effortId: null,
    archived: false,
  },
  models: [],
  efforts: [],
  projects: [{ id: "desk", name: "Desk", granted: false, pathHint: "/workspace/desk" }],
  globalSkills: { state: "unavailable", reason: "Directory unavailable" },
  projectSkills: { state: "empty" },
  persona: {
    self_agreement: doc,
    self_habits: { ...doc, body: "", hasPrevious: false, history: [] },
  },
  deletionImpact: "Removes this identity.",
  onNameChange: vi.fn(),
  onPickAvatar: vi.fn(),
  onSelectModel: vi.fn(),
  onSelectEffort: vi.fn(),
  onToggleProjectGrant: vi.fn(),
  onToggleSkill: vi.fn(),
  onResetPersona: vi.fn(),
  onRevertPersona: vi.fn(),
  onDeleteBot: vi.fn(),
  onArchiveBot: vi.fn(),
  onRestoreBot: vi.fn(),
};
describe("Bot configuration", () => {
  it("shows the current portrait, all neighbor choices and projected readiness", () => {
    const html = render(<BotConfigModal {...settings} />);
    expect(html).toContain("Configure Ada");
    expect(html).toContain("Model not ready");
    expect(html.match(/aria-label="[^"]+ portrait"/g)).toHaveLength(12);
    expect(html).toContain("Reasoning effort");
  });
  it("retains a saved model missing from the catalog and labels the selected effort", () => {
    const html = render(
      <BotConfigModal
        {...settings}
        bot={{ ...settings.bot, modelId: "retired-model", effortId: "high" }}
        efforts={[{ id: "high", name: "High effort" }]}
      />,
    );
    expect(html).toContain(">retired-model<");
    expect(html).toContain(">High effort<");
  });
  it("exposes each grant separately and distinguishes unavailable skills from an empty listing", () => {
    const access = render(<BotConfigModal {...settings} initialSection="access" />);
    expect(access).toContain("/workspace/desk");
    expect(access).toContain('aria-checked="false"');
    const skills = render(<BotConfigModal {...settings} initialSection="skills" />);
    expect(skills).toContain("Directory unavailable");
    expect(skills.match(/No skills found/g)).toHaveLength(1);
    expect(skills).not.toContain('role="switch"');
  });
  it("shows the current document and its recovery actions with revision history collapsed", () => {
    const html = render(<BotConfigModal {...settings} initialSection="persona" />);
    for (const text of [
      "Long-Term Agreement",
      "Behavioral Habits",
      doc.body,
      "Revision history",
      "Revert to previous",
      "Reset to empty",
      "Revision r3",
    ])
      expect(html).toContain(text);
    expect(html).not.toContain("<textarea");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain(doc.history[0]!.content);
    expect(html).not.toContain("<input");
    expect(html).not.toContain("Confirm reset");
  });
  it("shows restore for an archived Bot alongside the supplied deletion impact", () => {
    const html = render(
      <BotConfigModal
        {...settings}
        bot={{ ...settings.bot, archived: true }}
        initialSection="more"
      />,
    );
    expect(html).toContain("Restore");
    expect(html).toContain(settings.deletionImpact);
    expect(html).not.toContain("Archive Bot");
  });
});
describe("Creation dialogs", () => {
  it("offers no-model Bot creation and an optional initial persona", () => {
    const html = render(
      <CreateBotModal open onOpenChange={vi.fn()} onCreate={vi.fn()} models={[]} />,
    );
    expect(html).toContain("No default model");
    expect(html).toContain("Choose a model before chatting.");
    expect(html).toContain("Upload portrait");
    expect(html).toContain("Initial persona (optional)");
    expect(html).toMatch(/<button[^>]*(?=[^>]*type="submit")(?=[^>]*disabled)/);
  });
  it("starts with unchecked members, an empty coordinator and no mounted project", () => {
    const html = render(
      <CreateRoomModal
        open
        onOpenChange={vi.fn()}
        onCreate={vi.fn()}
        bots={[settings.bot]}
        projects={settings.projects}
      />,
    );
    expect(html).toContain('role="checkbox"');
    expect(html).toContain('aria-checked="false"');
    expect(html.match(/role="combobox"/g)).toHaveLength(2);
    expect(html).toContain("Select a member");
    expect(html).toContain("No project mounted");
    expect(html).toMatch(/<button[^>]*(?=[^>]*type="submit")(?=[^>]*disabled)/);
  });
});

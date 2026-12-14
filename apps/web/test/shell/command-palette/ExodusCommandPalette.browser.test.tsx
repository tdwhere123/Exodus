import { emptyObservationProjectionState } from "@exodus/client-runtime/observation";
import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { BotId, ConversationId, ProjectId, RoomId } from "@exodus/contracts/protocol/identity";
import { GTProvider } from "gt-react";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { createSpaceStore } from "~/space/spaceStore";
import { defineViewManifest } from "~/space/viewRegistry";
import { GitBranch, Layout } from "~/ui/icons";
import { render } from "../../render";
import type { CommandPaletteDataSource } from "~/shell/command-palette/commandPaletteTypes";
import { ConnectedExodusCommandPalette } from "~/shell/command-palette/ConnectedExodusCommandPalette";
import { ExodusCommandPalette } from "~/shell/command-palette/ExodusCommandPalette";

const BOT_LIN = BotId.make("bot-lin");
const BOT_ADA = BotId.make("bot-ada");
const CONV_LIN = ConversationId.make("conv-lin");
const CONV_ADA = ConversationId.make("conv-ada");
const CONV_ROOM = ConversationId.make("conv-room");
const ROOM_STUDIO = RoomId.make("room-studio");
const PROJECT_ONE = ProjectId.make("proj-one");

function makeDataSource(): CommandPaletteDataSource {
  return {
    bots: [
      { botId: BOT_LIN, name: "Lin", conversationId: CONV_LIN, isMain: true },
      { botId: BOT_ADA, name: "Ada", conversationId: CONV_ADA },
    ],
    rooms: [
      {
        roomId: ROOM_STUDIO,
        name: "Design Room",
        conversationId: CONV_ROOM,
        memberNames: ["Lin", "Ada"],
      },
    ],
    spaces: [
      { id: "default", name: "Default", isDefault: true, isActive: true, viewCount: 1 },
      { id: "space-focus", name: "Focus Space", isDefault: false, isActive: false, viewCount: 2 },
    ],
    openResources: [
      {
        identityKey: "file:proj-one:notes.md",
        resource: { kind: "file", projectId: PROJECT_ONE, path: "notes.md" },
        title: "notes.md",
        subtitle: "Project notes",
        container: "resources",
        paneIndex: 0,
      },
    ],
    automations: [
      {
        id: "rule-1",
        kind: "rule",
        title: "Morning brief",
        subtitle: "Weekdays 09:00",
      },
    ],
    optionalViews: [
      {
        kind: "pr",
        title: "Pull Requests",
        enabled: true,
        resource: { kind: "pr", projectId: PROJECT_ONE, repository: "exodus/app", number: 7 },
      },
      {
        kind: "device",
        title: "Disabled Devices",
        enabled: false,
        resource: { kind: "device", hostId: "h1" as never, deviceId: "d1" as never },
      },
    ],
    currentTheme: "ember",
  };
}

function PaletteHarness({
  initialOpen = false,
  onSelectConversation,
  onSwitchSpace,
  onFocusOpenResource,
  onOpenSettings,
  onOpenView,
}: {
  readonly initialOpen?: boolean;
  readonly onSelectConversation?: (
    conversationId: ConversationId,
    context: { kind: "bot"; botId: BotId } | { kind: "room"; roomId: RoomId },
  ) => void;
  readonly onSwitchSpace?: (spaceId: string) => void;
  readonly onFocusOpenResource?: (resource: {
    identityKey: string;
    container: "activity" | "resources";
  }) => void;
  readonly onOpenSettings?: (section?: string) => void;
  readonly onOpenView?: (resource: unknown, kind: string) => void;
}) {
  const [open, setOpen] = useState(initialOpen);
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <div data-exodus-shell="" data-exodus-theme="ember">
        <button type="button" onClick={() => setOpen(true)}>
          Open palette
        </button>
        <ExodusCommandPalette
          open={open}
          onOpenChange={setOpen}
          dataSource={makeDataSource()}
          onSelectConversation={onSelectConversation}
          onSwitchSpace={onSwitchSpace}
          onFocusOpenResource={onFocusOpenResource}
          onOpenSettings={onOpenSettings}
          onOpenView={onOpenView}
        />
      </div>
    </GTProvider>
  );
}

describe("ExodusCommandPalette browser behavior", () => {
  it("toggles via Meta+K / Control+K and ignores IME composition events", async () => {
    await using _screen = await render(<PaletteHarness />);

    // IME composing keydown must not open the palette.
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "k",
        metaKey: true,
        isComposing: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await expect
      .element(page.getByRole("dialog", { name: "Command palette" }))
      .not.toBeInTheDocument();

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "k",
        ctrlKey: true,
        keyCode: 229,
        bubbles: true,
        cancelable: true,
      }),
    );
    await expect
      .element(page.getByRole("dialog", { name: "Command palette" }))
      .not.toBeInTheDocument();

    await userEvent.keyboard("{Control>}k{/Control}");
    await expect.element(page.getByRole("dialog", { name: "Command palette" })).toBeVisible();

    await userEvent.keyboard("{Control>}k{/Control}");
    await expect
      .element(page.getByRole("dialog", { name: "Command palette" }))
      .not.toBeInTheDocument();

    await userEvent.keyboard("{Meta>}k{/Meta}");
    await expect.element(page.getByRole("dialog", { name: "Command palette" })).toBeVisible();
  });

  it("filters items, omits disabled optional views, and closes on Escape without mutating state", async () => {
    const onSelectConversation = vi.fn();
    const onSwitchSpace = vi.fn();
    const onFocusOpenResource = vi.fn();
    const onOpenSettings = vi.fn();
    const onOpenView = vi.fn();

    await using screen = await render(
      <PaletteHarness
        initialOpen
        onSelectConversation={onSelectConversation}
        onSwitchSpace={onSwitchSpace}
        onFocusOpenResource={onFocusOpenResource}
        onOpenSettings={onOpenSettings}
        onOpenView={onOpenView}
      />,
    );

    const dialog = page.getByRole("dialog", { name: "Command palette" });
    await expect.element(dialog).toBeVisible();
    await expect.element(page.getByText("Disabled Devices")).not.toBeInTheDocument();

    const input = page.getByRole("combobox");
    await userEvent.fill(input, "Focus Space");
    await expect.element(page.getByText("Focus Space")).toBeVisible();
    await expect.element(page.getByText("Morning brief")).not.toBeInTheDocument();

    await userEvent.keyboard("{ArrowDown}{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();

    expect(onSelectConversation).not.toHaveBeenCalled();
    expect(onSwitchSpace).not.toHaveBeenCalled();
    expect(onFocusOpenResource).not.toHaveBeenCalled();
    expect(onOpenSettings).not.toHaveBeenCalled();
    expect(onOpenView).not.toHaveBeenCalled();
    void screen;
  });

  it("executes selected Bot, Room, Space, Open Resource, and Settings entries and closes", async () => {
    const onSelectConversation = vi.fn();
    const onSwitchSpace = vi.fn();
    const onFocusOpenResource = vi.fn();
    const onOpenSettings = vi.fn();

    await using screen = await render(
      <PaletteHarness
        onSelectConversation={onSelectConversation}
        onSwitchSpace={onSwitchSpace}
        onFocusOpenResource={onFocusOpenResource}
        onOpenSettings={onOpenSettings}
      />,
    );

    // Select a Bot via search + ArrowDown/ArrowUp + Enter.
    await screen.getByRole("button", { name: "Open palette" }).click();
    await userEvent.fill(page.getByRole("combobox"), "Ada");
    await userEvent.keyboard("{ArrowDown}{ArrowUp}{Enter}");
    await expect
      .element(page.getByRole("dialog", { name: "Command palette" }))
      .not.toBeInTheDocument();
    expect(onSelectConversation).toHaveBeenCalledWith(CONV_ADA, { kind: "bot", botId: BOT_ADA });

    // Select a Room via click.
    await screen.getByRole("button", { name: "Open palette" }).click();
    await userEvent.fill(page.getByRole("combobox"), "Design Room");
    await page.getByText("Design Room").click();
    expect(onSelectConversation).toHaveBeenCalledWith(CONV_ROOM, {
      kind: "room",
      roomId: ROOM_STUDIO,
    });

    // Select a Space.
    await screen.getByRole("button", { name: "Open palette" }).click();
    await userEvent.fill(page.getByRole("combobox"), "Focus Space");
    await page.getByText("Focus Space").click();
    expect(onSwitchSpace).toHaveBeenCalledWith("space-focus");

    // Select an open resource.
    await screen.getByRole("button", { name: "Open palette" }).click();
    await userEvent.fill(page.getByRole("combobox"), "notes.md");
    await page.getByText("notes.md").click();
    expect(onFocusOpenResource).toHaveBeenCalledWith(
      expect.objectContaining({
        identityKey: "file:proj-one:notes.md",
        container: "resources",
      }),
    );

    // Select a Settings section.
    await screen.getByRole("button", { name: "Open palette" }).click();
    await userEvent.fill(page.getByRole("combobox"), "Appearance");
    await page.getByRole("option", { name: /^Appearance & Editor\b/ }).click();
    expect(onOpenSettings).toHaveBeenCalledWith("appearance");
  });

  it("leaves InteractionTargetStore and SpaceStore untouched on open, filter, and Escape", async () => {
    const interactionStore = createInteractionTargetStore({ storage: null });
    const spaceStore = createSpaceStore({
      storage: null,
      viewManifests: [
        defineViewManifest({
          kind: "git",
          domain: "git",
          title: () => "Git workbench",
          icon: GitBranch,
          containers: ["resources"],
          identityKey: (ref) => `git:${ref.projectId}`,
          persistenceKey: (ref) => `git:${ref.projectId}`,
          defaultEnabled: true,
          disableable: true,
          load: async () => ({ default: () => null }),
        }),
        defineViewManifest({
          kind: "attention",
          domain: "work",
          title: () => "Pending",
          icon: Layout,
          containers: ["resources", "activity"],
          identityKey: () => "attention",
          persistenceKey: () => "attention",
          defaultEnabled: true,
          disableable: true,
          load: async () => ({ default: () => null }),
        }),
      ],
    });
    interactionStore.setExplicitTarget({ conversationId: CONV_LIN }, "user-select");
    const secondSpace = spaceStore.createSpace({
      name: "Work Space",
      mode: "default",
      activate: false,
    });
    spaceStore.setViewKindEnabled("git", false);

    function ConnectedHarness() {
      const [open, setOpen] = useState(true);
      return (
        <GTProvider locale="en" translations={{ en: {} }}>
          <ConnectedExodusCommandPalette
            open={open}
            onOpenChange={setOpen}
            environmentId={null}
            spaceStore={spaceStore}
            interactionStore={interactionStore}
          />
        </GTProvider>
      );
    }

    try {
      await using screen = await render(<ConnectedHarness />);
      await expect.element(page.getByRole("dialog", { name: "Command palette" })).toBeVisible();
      await expect.element(page.getByText("Pending")).toBeVisible();
      await expect.element(page.getByText("Git workbench")).not.toBeInTheDocument();

      await userEvent.fill(page.getByRole("combobox"), secondSpace.name);
      await userEvent.keyboard("{Escape}");

      await expect
        .element(page.getByRole("dialog", { name: "Command palette" }))
        .not.toBeInTheDocument();
      expect(interactionStore.getActiveTarget()).toEqual({ conversationId: CONV_LIN });
      expect(spaceStore.getSnapshot().activeSpaceId).toBe("default");

      // Re-open with Cmd+K and select the second Space: switches Space without touching target.
      await userEvent.keyboard("{Meta>}k{/Meta}");
      await userEvent.fill(page.getByRole("combobox"), secondSpace.name);
      await page.getByText(secondSpace.name).click();
      await expect
        .element(page.getByRole("dialog", { name: "Command palette" }))
        .not.toBeInTheDocument();
      expect(spaceStore.getSnapshot().activeSpaceId).toBe(secondSpace.id);
      expect(interactionStore.getActiveTarget()).toEqual({ conversationId: CONV_LIN });
      void screen;
      void emptyDomainProjectionState;
      void emptyObservationProjectionState;
    } finally {
      spaceStore.dispose();
    }
  });
});

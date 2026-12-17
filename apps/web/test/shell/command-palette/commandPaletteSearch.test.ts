import {
  BotId,
  ConversationId,
  ObservationRuleId,
  ObservationSubscriptionId,
  ProjectId,
  RoomId,
} from "@exodus/contracts/protocol/identity";
import { describe, expect, it, vi } from "vite-plus/test";

import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { createSpaceStore } from "~/space/spaceStore";
import {
  buildCommandPaletteEntries,
  executeCommandPaletteEntry,
  isCommandPaletteToggleShortcut,
  resolveNextExodusTheme,
  searchCommandPalette,
} from "~/shell/command-palette/commandPaletteSearch";
import {
  COMMAND_PALETTE_GROUP_ORDER,
  type CommandPaletteDataSource,
} from "~/shell/command-palette/commandPaletteTypes";

const BOT_LIN = BotId.make("bot-lin");
const BOT_ADA = BotId.make("bot-ada");
const BOT_ARCHIVED = BotId.make("bot-archived");
const CONV_LIN = ConversationId.make("conv-lin");
const CONV_ADA = ConversationId.make("conv-ada");
const CONV_ROOM_DESIGN = ConversationId.make("conv-room-design");
const ROOM_DESIGN = RoomId.make("room-design");
const PROJECT_EXODUS = ProjectId.make("proj-exodus");
const RULE_MORNING = ObservationRuleId.make("rule-morning");
const SUB_GITHUB = ObservationSubscriptionId.make("sub-github");

function makeSampleDataSource(
  overrides: Partial<CommandPaletteDataSource> = {},
): CommandPaletteDataSource {
  return {
    bots: [
      {
        botId: BOT_LIN,
        name: "Lin",
        conversationId: CONV_LIN,
        isMain: true,
        modelLabel: "claude-sonnet-4-6",
        keywords: ["林", "companion"],
      },
      {
        botId: BOT_ADA,
        name: "Ada Lovelace",
        conversationId: CONV_ADA,
        statusLabel: "Replying",
        keywords: ["math"],
      },
      {
        botId: BOT_ARCHIVED,
        name: "Old Neighbor",
        conversationId: null,
        lifecycle: "archived",
      },
    ],
    rooms: [
      {
        roomId: ROOM_DESIGN,
        name: "Design Studio",
        conversationId: CONV_ROOM_DESIGN,
        memberNames: ["Lin", "Ada"],
        projectName: "Exodus",
      },
    ],
    spaces: [
      {
        id: "default",
        name: "Default",
        isDefault: true,
        isActive: true,
        viewCount: 2,
      },
      {
        id: "space-reading",
        name: "Reading Room",
        isDefault: false,
        isActive: false,
        viewCount: 3,
      },
    ],
    openResources: [
      {
        identityKey: "file:proj-exodus:README.md",
        resource: { kind: "file", projectId: PROJECT_EXODUS, path: "README.md" },
        title: "README.md",
        subtitle: "proj-exodus / README.md",
        container: "resources",
        paneIndex: 0,
        isActive: true,
      },
    ],
    automations: [
      {
        id: RULE_MORNING,
        kind: "rule",
        title: "Morning digest",
        subtitle: "Weekdays 09:00 · Lin",
        statusLabel: "Active",
        ruleId: RULE_MORNING,
        responsibleBotId: BOT_LIN,
      },
      {
        id: SUB_GITHUB,
        kind: "subscription",
        title: "GitHub pull requests",
        subtitle: "Polling every 5m",
        statusLabel: "Paused",
        subscriptionId: SUB_GITHUB,
      },
    ],
    optionalViews: [
      {
        kind: "pr",
        title: "Pull Requests",
        subtitle: "Review repository pull requests",
        enabled: true,
        resource: {
          kind: "pr",
          projectId: PROJECT_EXODUS,
          repository: "exodus/app",
          number: 42,
        },
      },
      {
        kind: "git",
        title: "Git Workbench",
        subtitle: "Inspect changes and commit history",
        enabled: false,
        resource: { kind: "git", projectId: PROJECT_EXODUS },
      },
      {
        kind: "device",
        title: "Devices",
        subtitle: "Simulators and mobile devices",
        enabled: false,
        resource: {
          kind: "device",
          hostId: "host-local" as never,
          deviceId: "sim-1" as never,
        },
      },
    ],
    currentTheme: "ember",
    ...overrides,
  };
}

describe("commandPaletteSearch", () => {
  it("builds entries across all Exodus groups, omits archived bots and disabled optional views, and excludes legacy ADE clutter", () => {
    const result = searchCommandPalette(makeSampleDataSource(), "");
    expect(result.groups.map((group) => group.id)).toEqual([...COMMAND_PALETTE_GROUP_ORDER]);

    const ids = result.entries.map((entry) => entry.id);
    expect(ids).toContain(`bot:${BOT_LIN}`);
    expect(ids).toContain(`bot:${BOT_ADA}`);
    expect(ids).not.toContain(`bot:${BOT_ARCHIVED}`);
    expect(ids).toContain(`room:${ROOM_DESIGN}`);
    expect(ids).toContain("space:default");
    expect(ids).toContain("space:space-reading");
    expect(ids).toContain("open-resource:file:proj-exodus:README.md");
    expect(ids).toContain(`automation:rule:${RULE_MORNING}`);
    expect(ids).toContain(`automation:subscription:${SUB_GITHUB}`);
    expect(ids).toContain("settings:appearance");
    expect(ids).toContain("view:pr");
    expect(ids).toContain("command:new-space");
    expect(ids).toContain("command:open-settings");
    expect(ids).toContain("command:switch-theme");

    expect(ids).not.toContain("view:git");
    expect(ids).not.toContain("view:device");

    const singleViewPalette = searchCommandPalette(
      makeSampleDataSource({
        spaces: [{ id: "default", name: "Default", isDefault: true, isActive: true, viewCount: 1 }],
      }),
      "",
    );
    const spaceEntry = singleViewPalette.entries.find((entry) => entry.id === "space:default");
    expect(spaceEntry?.subtitle).toBe("1 view");
    const multiViewPalette = searchCommandPalette(makeSampleDataSource(), "");
    expect(multiViewPalette.entries.find((entry) => entry.id === "space:default")?.subtitle).toBe(
      "2 views",
    );
    const noCountDefaultPalette = searchCommandPalette(
      makeSampleDataSource({
        spaces: [{ id: "default", name: "Default", isDefault: true, isActive: true }],
      }),
      "",
    );
    expect(
      noCountDefaultPalette.entries.find((entry) => entry.id === "space:default")?.subtitle,
    ).toBeUndefined();

    const titles = result.entries.map((entry) => entry.title.toLowerCase());
    expect(titles.some((title) => title.includes("thread"))).toBe(false);
    expect(titles.some((title) => title.includes("terminal drawer"))).toBe(false);
  });

  it("ranks exact and prefix title matches ahead of keyword and subtitle matches across groups", () => {
    const linSearch = searchCommandPalette(makeSampleDataSource(), "lin");
    expect(linSearch.rankedEntries[0]?.entry.id).toBe(`bot:${BOT_LIN}`);
    const linGroupIds = linSearch.groups.map((group) => group.id);
    expect(linGroupIds.slice(0, 3)).toEqual(["bots", "rooms", "automations"]);
    // Exact title match ("Lin") scores better than keyword ("Design Studio") and subtitle ("Morning digest").
    const designScore = linSearch.rankedEntries.find(
      (item) => item.entry.id === `room:${ROOM_DESIGN}`,
    )?.score;
    const digestScore = linSearch.rankedEntries.find(
      (item) => item.entry.id === `automation:rule:${RULE_MORNING}`,
    )?.score;
    expect(linSearch.rankedEntries[0]!.score).toBeLessThan(designScore!);
    expect(designScore!).toBeLessThan(digestScore!);

    const caseInsensitive = searchCommandPalette(makeSampleDataSource(), "ADA");
    expect(caseInsensitive.rankedEntries[0]?.entry.id).toBe(`bot:${BOT_ADA}`);

    const cjkSearch = searchCommandPalette(makeSampleDataSource(), "外观");
    expect(cjkSearch.rankedEntries[0]?.entry.id).toBe("settings:appearance");

    const resourceSearch = searchCommandPalette(makeSampleDataSource(), "readme");
    expect(resourceSearch.rankedEntries[0]?.entry.id).toBe(
      "open-resource:file:proj-exodus:README.md",
    );

    const automationSearch = searchCommandPalette(makeSampleDataSource(), "digest");
    expect(automationSearch.rankedEntries[0]?.entry.id).toBe(`automation:rule:${RULE_MORNING}`);

    const multiToken = searchCommandPalette(makeSampleDataSource(), "settings models");
    expect(multiToken.rankedEntries[0]?.entry.id).toBe("settings:models");
  });

  it.each([
    ["General", "general"],
    ["通用", "general"],
    ["Usage", "usage"],
    ["用量", "usage"],
    ["Backup", "backup"],
    ["备份", "backup"],
    ["Sign in with Google", "account"],
    ["Google login", "account"],
    ["使用 Google 登录", "account"],
    ["谷歌登陆", "account"],
    ["快捷键", "shortcuts"],
    ["keyboard shortcuts", "shortcuts"],
    ["环境监听", "observation"],
    ["provider", "models"],
    ["Projects & Access", "projects"],
    ["Spaces & Views", "spaces"],
    ["Host & Clients", "devices"],
  ] as const)("finds the existing Settings destination for %s", (query, section) => {
    const result = searchCommandPalette(makeSampleDataSource(), query);
    const settings = result.rankedEntries.find(({ entry }) => entry.group === "settings")?.entry;
    expect(settings?.action).toEqual({ kind: "open-settings", section });
    expect(settings?.iconKind).toBe(section);
  });

  it.each([
    ["Gmail", "observation", "external-accounts"],
    ["谷歌邮箱", "observation", "external-accounts"],
    ["IMAP", "observation", "external-accounts"],
    ["external accounts", "observation", "external-accounts"],
    ["外部账号", "observation", "external-accounts"],
    ["检查更新", "diagnostics", "check-updates"],
    ["Check for updates", "diagnostics", "check-updates"],
    ["日志路径", "diagnostics", "logs-path"],
    ["log path", "diagnostics", "logs-path"],
  ] as const)(
    "opens the exact Settings destination for %s without invoking its control",
    (query, section, row) => {
      const result = searchCommandPalette(makeSampleDataSource(), query);
      const first = result.rankedEntries[0]?.entry;
      if (row === "external-accounts") {
        // Account searches should not also offer the generic monitoring page.
        const destinations = result.entries.filter(
          ({ action }) => action.kind === "open-settings" && action.section === section,
        );
        expect(destinations).toEqual([first]);
      }
      expect(first?.action).toEqual({ kind: "open-settings", section, row });
      const onOpenSettings = vi.fn();
      expect(executeCommandPaletteEntry(first!, { onOpenSettings }, vi.fn())).toBe(true);
      expect(onOpenSettings).toHaveBeenCalledOnce();
      expect(onOpenSettings).toHaveBeenCalledWith(section, row);
      expect(searchCommandPalette(makeSampleDataSource(), "").entries).not.toContainEqual(first);
    },
  );

  it("never surfaces disabled optional views even when queried directly", () => {
    const gitSearch = searchCommandPalette(makeSampleDataSource(), "git");
    expect(gitSearch.entries.some((entry) => entry.id === "view:git")).toBe(false);

    const deviceSearch = searchCommandPalette(makeSampleDataSource(), "simulators");
    expect(deviceSearch.entries.some((entry) => entry.id === "view:device")).toBe(false);
  });

  it("cycles Exodus themes deterministically", () => {
    expect(resolveNextExodusTheme("ember")).toBe("grove");
    expect(resolveNextExodusTheme("grove")).toBe("ocean");
    expect(resolveNextExodusTheme("ocean")).toBe("dark");
    expect(resolveNextExodusTheme("dark")).toBe("ember");
  });

  it.each([
    ["Create Bot", "command:create-bot", "onCreateBot"],
    ["Create Room", "command:create-room", "onCreateRoom"],
  ] as const)("dispatches the %s command to its modal callback", (query, id, handler) => {
    const source = makeSampleDataSource({ canCreateBot: true, canCreateRoom: true });
    const entry = searchCommandPalette(source, query).entries.find((item) => item.id === id);
    expect(entry).toBeDefined();
    if (!entry) return;
    const onCreateBot = vi.fn();
    const onCreateRoom = vi.fn();
    const handlers = { onCreateBot, onCreateRoom };
    const close = vi.fn();
    expect(executeCommandPaletteEntry(entry, handlers, close)).toBe(true);
    expect(handlers[handler]).toHaveBeenCalledOnce();
    expect(
      handlers[handler === "onCreateBot" ? "onCreateRoom" : "onCreateBot"],
    ).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  });

  it("matches Cmd+K / Ctrl+K shortcuts and ignores IME composition events", () => {
    expect(isCommandPaletteToggleShortcut({ key: "k", metaKey: true })).toBe(true);
    expect(isCommandPaletteToggleShortcut({ key: "K", ctrlKey: true })).toBe(true);
    expect(isCommandPaletteToggleShortcut({ key: "k", metaKey: true, shiftKey: true })).toBe(false);
    expect(isCommandPaletteToggleShortcut({ key: "k", ctrlKey: true, altKey: true })).toBe(false);
    expect(isCommandPaletteToggleShortcut({ key: "k", metaKey: true, repeat: true })).toBe(false);
    expect(
      isCommandPaletteToggleShortcut({ key: "k", metaKey: true, defaultPrevented: true }),
    ).toBe(false);
    expect(isCommandPaletteToggleShortcut({ key: "k", metaKey: true, isComposing: true })).toBe(
      false,
    );
    expect(
      isCommandPaletteToggleShortcut({
        key: "k",
        ctrlKey: true,
        nativeEvent: { isComposing: true },
      }),
    ).toBe(false);
    expect(isCommandPaletteToggleShortcut({ key: "k", metaKey: true, keyCode: 229 })).toBe(false);
  });

  it("dispatches only explicit selections and never mutates stores during build or search", () => {
    const interactionStore = createInteractionTargetStore({ storage: null });
    const spaceStore = createSpaceStore({ storage: null });
    try {
      interactionStore.setExplicitTarget({ conversationId: CONV_ADA }, "user-select");
      const beforeTarget = interactionStore.getActiveTarget();
      const beforeSpaceId = spaceStore.getSnapshot().activeSpaceId;

      const entries = buildCommandPaletteEntries(makeSampleDataSource());
      searchCommandPalette(entries, "lin");
      searchCommandPalette(entries, "reading");

      expect(interactionStore.getActiveTarget()).toBe(beforeTarget);
      expect(spaceStore.getSnapshot().activeSpaceId).toBe(beforeSpaceId);

      const onSelectConversation = vi.fn();
      const onSwitchSpace = vi.fn();
      const onOpenSettings = vi.fn();
      const onFocusOpenResource = vi.fn();
      const onOpenView = vi.fn();
      const onOpenAutomation = vi.fn();
      const onCreateSpace = vi.fn();
      const onSwitchTheme = vi.fn();
      const onClose = vi.fn();

      const handlers = {
        onSelectConversation,
        onSwitchSpace,
        onOpenSettings,
        onFocusOpenResource,
        onOpenView,
        onOpenAutomation,
        onCreateSpace,
        onSwitchTheme,
      };

      const find = (id: string) => entries.find((entry) => entry.id === id)!;

      expect(executeCommandPaletteEntry(find(`bot:${BOT_LIN}`), handlers, onClose)).toBe(true);
      expect(onSelectConversation).toHaveBeenCalledWith(CONV_LIN, { kind: "bot", botId: BOT_LIN });

      expect(executeCommandPaletteEntry(find(`room:${ROOM_DESIGN}`), handlers, onClose)).toBe(true);
      expect(onSelectConversation).toHaveBeenCalledWith(CONV_ROOM_DESIGN, {
        kind: "room",
        roomId: ROOM_DESIGN,
      });

      expect(executeCommandPaletteEntry(find("space:space-reading"), handlers, onClose)).toBe(true);
      expect(onSwitchSpace).toHaveBeenCalledWith("space-reading");

      expect(
        executeCommandPaletteEntry(
          find("open-resource:file:proj-exodus:README.md"),
          handlers,
          onClose,
        ),
      ).toBe(true);
      expect(onFocusOpenResource).toHaveBeenCalledWith(
        expect.objectContaining({
          identityKey: "file:proj-exodus:README.md",
          container: "resources",
          paneIndex: 0,
        }),
      );

      expect(
        executeCommandPaletteEntry(find(`automation:rule:${RULE_MORNING}`), handlers, onClose),
      ).toBe(true);
      expect(onOpenAutomation).toHaveBeenCalledWith(
        expect.objectContaining({ automationKind: "rule", id: RULE_MORNING, ruleId: RULE_MORNING }),
      );

      expect(executeCommandPaletteEntry(find("settings:appearance"), handlers, onClose)).toBe(true);
      expect(onOpenSettings).toHaveBeenCalledWith("appearance");

      expect(executeCommandPaletteEntry(find("view:pr"), handlers, onClose)).toBe(true);
      expect(onOpenView).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "pr", number: 42 }),
        "pr",
      );

      expect(executeCommandPaletteEntry(find("command:new-space"), handlers, onClose)).toBe(true);
      expect(onCreateSpace).toHaveBeenCalledOnce();

      expect(executeCommandPaletteEntry(find("command:switch-theme"), handlers, onClose)).toBe(
        true,
      );
      expect(onSwitchTheme).toHaveBeenCalledWith("grove");

      expect(onClose).toHaveBeenCalledTimes(9);
    } finally {
      spaceStore.dispose();
    }
  });
});

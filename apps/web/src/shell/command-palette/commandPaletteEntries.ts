import { isMacPlatform } from "@exodus/shared/keybindings";
import { msg } from "gt-react";

import { SETTINGS_SECTIONS } from "~/domains/settings/settingsTypes";
import { m, type MessageResolver } from "~/i18n/messages";
import { EXODUS_THEME_IDS, type ExodusThemeId } from "~/ui/theme";
import type {
  CommandPaletteActionHandlers,
  CommandPaletteAutomationInput,
  CommandPaletteBotInput,
  CommandPaletteCustomCommandInput,
  CommandPaletteDataSource,
  CommandPaletteEntry,
  CommandPaletteOpenResourceInput,
  CommandPaletteOptionalViewInput,
  CommandPaletteRoomInput,
  CommandPaletteSettingsSectionInput,
  CommandPaletteSpaceInput,
} from "./commandPaletteTypes";

function resolveThemeDisplayName(theme: ExodusThemeId, translate: MessageResolver): string {
  switch (theme) {
    case "ember":
      return translate(msg("Ember"));
    case "grove":
      return translate(msg("Grove"));
    case "ocean":
      return translate(msg("Ocean"));
    case "dark":
      return translate(msg("Dark"));
  }
}

export function resolveNextExodusTheme(currentTheme: ExodusThemeId = "ember"): ExodusThemeId {
  const index = EXODUS_THEME_IDS.indexOf(currentTheme);
  if (index === -1) return EXODUS_THEME_IDS[0];
  return EXODUS_THEME_IDS[(index + 1) % EXODUS_THEME_IDS.length] ?? EXODUS_THEME_IDS[0];
}

function buildDefaultSettingsSections(
  translate: MessageResolver = m,
): readonly CommandPaletteSettingsSectionInput[] {
  return SETTINGS_SECTIONS.flatMap((section) => [
    {
      id: section.id,
      title: translate(section.title),
      subtitle: translate(section.subtitle),
      keywords: [
        ...section.keywords,
        ...("pageTitle" in section ? [translate(section.pageTitle)] : []),
        ...("legacyTitle" in section ? [translate(section.legacyTitle)] : []),
      ],
    },
    ...("rows" in section
      ? section.rows.map((row) => ({
          id: section.id,
          row: row.id,
          title: translate(row.title),
          subtitle: translate(section.title),
          keywords: row.keywords,
        }))
      : []),
  ]);
}

function buildBotEntry(
  bot: CommandPaletteBotInput,
  translate: MessageResolver,
): CommandPaletteEntry | null {
  if (bot.lifecycle !== undefined && bot.lifecycle !== "active") {
    return null;
  }
  const subtitleParts = [
    bot.statusLabel ?? (bot.isMain ? translate(msg("Main Bot")) : undefined),
    bot.modelLabel,
  ].filter((part): part is string => Boolean(part && part.trim().length > 0));
  const badge =
    bot.unreadCount !== undefined && bot.unreadCount !== null && bot.unreadCount > 0
      ? translate(msg("{count} unread", { count: bot.unreadCount }))
      : bot.isMain
        ? translate(msg("Main"))
        : undefined;

  return {
    id: `bot:${bot.botId}`,
    group: "bots",
    title: bot.name,
    avatar: bot.avatar,
    ...(subtitleParts.length > 0 ? { subtitle: subtitleParts.join(" · ") } : {}),
    keywords: ["bot", "neighbor", "main", "chat", bot.botId, ...(bot.keywords ?? [])],
    ...(badge ? { badge, badgeTone: "secondary" } : {}),
    iconKind: "bot",
    ...(bot.current ? { current: true } : {}),
    ...(bot.conversationId === null ? { disabled: true } : {}),
    action: {
      kind: "select-bot",
      botId: bot.botId,
      conversationId: bot.conversationId,
    },
  };
}

function buildRoomEntry(
  room: CommandPaletteRoomInput,
  translate: MessageResolver,
): CommandPaletteEntry {
  const membersText = room.memberNames?.filter(Boolean).join(", ");
  const subtitleParts = [membersText, room.projectName].filter((part): part is string =>
    Boolean(part && part.trim().length > 0),
  );
  const badge =
    room.unreadCount !== undefined && room.unreadCount !== null && room.unreadCount > 0
      ? translate(msg("{count} unread", { count: room.unreadCount }))
      : undefined;

  return {
    id: `room:${room.roomId}`,
    group: "rooms",
    title: room.name,
    ...(subtitleParts.length > 0 ? { subtitle: subtitleParts.join(" · ") } : {}),
    keywords: [
      "room",
      "group",
      "chat",
      room.roomId,
      ...(room.memberNames ?? []),
      ...(room.projectName ? [room.projectName] : []),
      ...(room.keywords ?? []),
    ],
    ...(badge ? { badge, badgeTone: "secondary" } : {}),
    iconKind: "room",
    ...(room.current ? { current: true } : {}),
    action: {
      kind: "select-room",
      roomId: room.roomId,
      conversationId: room.conversationId,
    },
  };
}

function buildSpaceEntry(
  space: CommandPaletteSpaceInput,
  translate: MessageResolver,
): CommandPaletteEntry {
  const displayName = space.isDefault ? translate(msg("Default")) : space.name;
  const subtitle =
    space.viewCount !== undefined
      ? space.viewCount === 1
        ? translate(msg("1 view"))
        : translate(msg("{count} views", { count: space.viewCount }))
      : undefined;
  const badge = space.isActive
    ? translate(msg("Current"))
    : space.isDefault
      ? translate(msg("Default"))
      : undefined;

  return {
    id: `space:${space.id}`,
    group: "spaces",
    title: displayName,
    ...(subtitle ? { subtitle } : {}),
    keywords: ["space", "workspace", "layout", space.id, space.name, ...(space.keywords ?? [])],
    ...(badge ? { badge, badgeTone: "secondary" } : {}),
    iconKind: space.isDefault ? "default-space" : "space",
    ...(space.isActive ? { current: true } : {}),
    action: {
      kind: "switch-space",
      spaceId: space.id,
    },
  };
}

function buildOpenResourceEntry(
  resource: CommandPaletteOpenResourceInput,
  translate: MessageResolver,
): CommandPaletteEntry {
  const containerLabel =
    resource.container === "activity"
      ? translate(msg("Activity pane"))
      : resource.paneIndex === 1
        ? translate(msg("Right pane 2"))
        : translate(msg("Right pane"));
  const subtitle = resource.subtitle ? `${resource.subtitle} · ${containerLabel}` : containerLabel;

  return {
    id: `open-resource:${resource.identityKey}`,
    group: "open-resources",
    title: resource.title,
    subtitle,
    keywords: [
      "resource",
      "open",
      "tab",
      resource.resource.kind,
      resource.identityKey,
      ...(resource.keywords ?? []),
    ],
    ...(resource.isActive ? { badge: translate(msg("Active")), badgeTone: "secondary" } : {}),
    iconKind: resource.resource.kind,
    resourceKind: resource.resource.kind,
    ...(resource.isActive ? { current: true } : {}),
    action: {
      kind: "focus-open-resource",
      resource: resource.resource,
      identityKey: resource.identityKey,
      container: resource.container,
      ...(resource.paneIndex !== undefined ? { paneIndex: resource.paneIndex } : {}),
    },
  };
}

function buildAutomationEntry(
  item: CommandPaletteAutomationInput,
  translate: MessageResolver,
): CommandPaletteEntry {
  const fallbackSubtitle =
    item.kind === "subscription"
      ? translate(msg("Observation subscription"))
      : translate(msg("Automation rule"));

  return {
    id: `automation:${item.kind}:${item.id}`,
    group: "automations",
    title: item.title,
    subtitle: item.subtitle ?? fallbackSubtitle,
    keywords: [
      "automation",
      item.kind,
      item.id,
      ...(item.statusLabel ? [item.statusLabel] : []),
      ...(item.keywords ?? []),
    ],
    ...(item.statusLabel
      ? { badge: item.statusLabel, badgeTone: item.statusTone ?? "secondary" }
      : {}),
    iconKind: item.kind === "subscription" ? "subscription" : "automation",
    action: {
      kind: "open-automation",
      automationKind: item.kind,
      id: item.id,
      ...(item.ruleId !== undefined ? { ruleId: item.ruleId } : {}),
      ...(item.subscriptionId !== undefined ? { subscriptionId: item.subscriptionId } : {}),
      ...(item.responsibleBotId !== undefined ? { responsibleBotId: item.responsibleBotId } : {}),
    },
  };
}

function buildSettingsEntry(section: CommandPaletteSettingsSectionInput): CommandPaletteEntry {
  return {
    id: section.row ? `settings:${section.id}:${section.row}` : `settings:${section.id}`,
    group: "settings",
    title: section.title,
    ...(section.subtitle ? { subtitle: section.subtitle } : {}),
    keywords: ["settings", section.id, ...(section.keywords ?? [])],
    iconKind: section.id,
    action: {
      kind: "open-settings",
      section: section.id,
      ...(section.row ? { row: section.row } : {}),
    },
  };
}

function buildOptionalViewEntry(view: CommandPaletteOptionalViewInput): CommandPaletteEntry | null {
  if (!view.enabled) return null;
  return {
    id: `view:${view.kind}`,
    group: "commands",
    title: view.title,
    ...(view.subtitle ? { subtitle: view.subtitle } : {}),
    keywords: ["view", "open", "panel", view.kind, ...(view.keywords ?? [])],
    ...(view.shortcut ? { shortcut: view.shortcut } : {}),
    iconKind: view.kind,
    resourceKind: view.kind,
    action: {
      kind: "open-view",
      resourceKind: view.kind,
      resource: view.resource,
    },
  };
}

function buildCustomCommandEntry(cmd: CommandPaletteCustomCommandInput): CommandPaletteEntry {
  return {
    id: `command:${cmd.id}`,
    group: "commands",
    title: cmd.title,
    ...(cmd.subtitle ? { subtitle: cmd.subtitle } : {}),
    keywords: ["command", cmd.id, ...(cmd.keywords ?? [])],
    ...(cmd.shortcut ? { shortcut: cmd.shortcut } : {}),
    ...(cmd.badge ? { badge: cmd.badge, badgeTone: cmd.badgeTone ?? "secondary" } : {}),
    iconKind: cmd.iconKind ?? "view",
    ...(cmd.disabled ? { disabled: true } : {}),
    action: {
      kind: "custom",
      commandId: cmd.id,
    },
  };
}

function buildDefaultGlobalCommands(
  source: CommandPaletteDataSource,
  translate: MessageResolver,
): readonly CommandPaletteEntry[] {
  if (source.includeDefaultCommands === false) return [];
  const nextTheme = resolveNextExodusTheme(source.currentTheme);
  const currentThemeLabel = source.currentTheme
    ? resolveThemeDisplayName(source.currentTheme, translate)
    : undefined;
  const nextThemeLabel = resolveThemeDisplayName(nextTheme, translate);

  return [
    ...(source.canCreateBot
      ? [
          {
            id: "command:create-bot",
            group: "commands",
            title: translate(msg("Create Bot")),
            keywords: ["new bot", "新建 Bot"],
            iconKind: "bot",
            action: { kind: "create-bot" },
          } satisfies CommandPaletteEntry,
        ]
      : []),
    ...(source.canCreateRoom
      ? [
          {
            id: "command:create-room",
            group: "commands",
            title: translate(msg("Create Room")),
            keywords: ["new room", "新建聊天室"],
            iconKind: "room",
            action: { kind: "create-room" },
          } satisfies CommandPaletteEntry,
        ]
      : []),
    {
      id: "command:new-space",
      group: "commands",
      title: translate(msg("Save current layout as new space")),
      subtitle: translate(msg("Save the current layout in a separate space")),
      keywords: ["new space", "create space", "space", "workspace", "新建空间"],
      iconKind: "new-space",
      action: { kind: "new-space" },
    },
    {
      id: "command:open-settings",
      group: "commands",
      title: translate(msg("Open Settings")),
      subtitle: translate(msg("Configure appearance, models, spaces, and devices")),
      keywords: ["settings", "preferences", "configure", "设置"],
      shortcut: [
        isMacPlatform(typeof navigator !== "undefined" ? navigator.platform : "") ? "⌘" : "Ctrl",
        ",",
      ],
      iconKind: "settings",
      action: { kind: "open-settings" },
    },
    ...(source.canOpenExtensions
      ? [
          {
            id: "command:open-extensions",
            group: "commands",
            title: translate(msg("Open Extensions")),
            subtitle: translate(msg("Manage views, plugins, skills, and MCP connections")),
            keywords: [
              "extensions",
              "plugins",
              "skills",
              "mcp",
              "capabilities",
              "扩展",
              "插件",
              "技能",
            ],
            iconKind: "view",
            action: { kind: "open-extensions" },
          } satisfies CommandPaletteEntry,
        ]
      : []),
    {
      id: "command:switch-theme",
      group: "commands",
      title: translate(msg("Switch Theme")),
      subtitle: currentThemeLabel
        ? translate(
            msg("Current: {current} · Next: {next}", {
              current: currentThemeLabel,
              next: nextThemeLabel,
            }),
          )
        : translate(msg("Switch between Ember, Grove, Ocean, and Dark")),
      keywords: ["theme", "appearance", "ember", "grove", "ocean", "dark", "切换主题", "外观"],
      iconKind: "switch-theme",
      action: { kind: "switch-theme", theme: nextTheme },
    },
  ];
}

export function buildCommandPaletteEntries(
  source: CommandPaletteDataSource,
  translate: MessageResolver = m,
): readonly CommandPaletteEntry[] {
  const entries: CommandPaletteEntry[] = [];

  for (const bot of source.bots ?? []) {
    const entry = buildBotEntry(bot, translate);
    if (entry) entries.push(entry);
  }
  for (const room of source.rooms ?? []) {
    entries.push(buildRoomEntry(room, translate));
  }
  for (const space of source.spaces ?? []) {
    entries.push(buildSpaceEntry(space, translate));
  }
  for (const resource of source.openResources ?? []) {
    entries.push(buildOpenResourceEntry(resource, translate));
  }
  for (const automation of source.automations ?? []) {
    entries.push(buildAutomationEntry(automation, translate));
  }
  const settingsSections = source.settingsSections ?? buildDefaultSettingsSections(translate);
  for (const section of settingsSections) {
    entries.push(buildSettingsEntry(section));
  }
  for (const view of source.optionalViews ?? []) {
    const entry = buildOptionalViewEntry(view);
    if (entry) entries.push(entry);
  }
  entries.push(...buildDefaultGlobalCommands(source, translate));
  for (const command of source.extraCommands ?? []) {
    entries.push(buildCustomCommandEntry(command));
  }

  return entries;
}

/**
 * Dispatches an explicit user selection from the palette and closes the dialog.
 * Opening, typing, arrowing, and closing without selection never invoke this helper.
 */
export function executeCommandPaletteEntry(
  entry: CommandPaletteEntry,
  handlers: CommandPaletteActionHandlers,
  onClose?: () => void,
): boolean {
  if (entry.disabled) return false;
  const { action } = entry;

  switch (action.kind) {
    case "select-bot":
      if (action.conversationId === null) return false;
      handlers.onSelectConversation?.(action.conversationId, {
        kind: "bot",
        botId: action.botId,
      });
      break;
    case "select-room":
      handlers.onSelectConversation?.(action.conversationId, {
        kind: "room",
        roomId: action.roomId,
      });
      break;
    case "switch-space":
      handlers.onSwitchSpace?.(action.spaceId);
      break;
    case "focus-open-resource":
      handlers.onFocusOpenResource?.({
        resource: action.resource,
        identityKey: action.identityKey,
        container: action.container,
        ...(action.paneIndex !== undefined ? { paneIndex: action.paneIndex } : {}),
      });
      break;
    case "open-automation":
      handlers.onOpenAutomation?.({
        automationKind: action.automationKind,
        id: action.id,
        ...(action.ruleId !== undefined ? { ruleId: action.ruleId } : {}),
        ...(action.subscriptionId !== undefined ? { subscriptionId: action.subscriptionId } : {}),
        ...(action.responsibleBotId !== undefined
          ? { responsibleBotId: action.responsibleBotId }
          : {}),
      });
      break;
    case "open-extensions":
      if (!handlers.onOpenCapabilities) return false;
      handlers.onOpenCapabilities();
      break;
    case "open-settings":
      if (action.row) handlers.onOpenSettings?.(action.section, action.row);
      else handlers.onOpenSettings?.(action.section);
      break;
    case "open-view":
      handlers.onOpenView?.(action.resource, action.resourceKind);
      break;
    case "new-space":
      handlers.onCreateSpace?.();
      break;
    case "create-bot":
      if (!handlers.onCreateBot) return false;
      handlers.onCreateBot();
      break;
    case "create-room":
      if (!handlers.onCreateRoom) return false;
      handlers.onCreateRoom();
      break;
    case "switch-theme":
      handlers.onSwitchTheme?.(action.theme);
      break;
    case "custom":
      handlers.onExecuteCustomCommand?.(action.commandId);
      break;
  }

  onClose?.();
  return true;
}

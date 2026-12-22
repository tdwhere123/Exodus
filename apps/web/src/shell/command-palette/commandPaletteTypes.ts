import type {
  BotId,
  ConversationId,
  ObservationRuleId,
  ObservationSubscriptionId,
  RoomId,
} from "@exodus/contracts/protocol/identity";
import type { ResourceRef, ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";
import type { InteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import type { SettingsRowId, SettingsSectionId } from "~/domains/settings/settingsTypes";
import type { SpaceStore } from "~/space/spaceStore";
import type { ExodusThemeId } from "~/ui/theme";

export const COMMAND_PALETTE_GROUP_ORDER = [
  "bots",
  "rooms",
  "spaces",
  "open-resources",
  "automations",
  "settings",
  "commands",
] as const;

export type CommandPaletteGroupId = (typeof COMMAND_PALETTE_GROUP_ORDER)[number];

export type CommandPaletteBadgeTone = "default" | "info" | "warning" | "error" | "secondary";

export type CommandPaletteIconKind =
  | "bot"
  | "room"
  | "space"
  | "default-space"
  | "automation"
  | "subscription"
  | "settings"
  | SettingsSectionId
  | "new-space"
  | "switch-theme"
  | "view"
  | ResourceRefKind;

export type CommandPaletteAction =
  | {
      readonly kind: "select-bot";
      readonly botId: BotId;
      readonly conversationId: ConversationId | null;
    }
  | {
      readonly kind: "select-room";
      readonly roomId: RoomId;
      readonly conversationId: ConversationId;
    }
  | {
      readonly kind: "switch-space";
      readonly spaceId: string;
    }
  | {
      readonly kind: "focus-open-resource";
      readonly resource: ResourceRef;
      readonly identityKey: string;
      readonly container: "activity" | "resources";
      readonly paneIndex?: number | undefined;
    }
  | {
      readonly kind: "open-automation";
      readonly automationKind: "rule" | "subscription";
      readonly id: string;
      readonly ruleId?: ObservationRuleId | undefined;
      readonly subscriptionId?: ObservationSubscriptionId | undefined;
      readonly responsibleBotId?: BotId | null | undefined;
    }
  | {
      readonly kind: "open-settings";
      readonly section?: SettingsSectionId | undefined;
      readonly row?: SettingsRowId | undefined;
    }
  | {
      readonly kind: "open-extensions";
    }
  | {
      readonly kind: "open-view";
      readonly resourceKind: ResourceRefKind;
      readonly resource: ResourceRef;
    }
  | {
      readonly kind: "new-space";
    }
  | {
      readonly kind: "create-bot" | "create-room";
    }
  | {
      readonly kind: "switch-theme";
      readonly theme?: ExodusThemeId | undefined;
    }
  | {
      readonly kind: "custom";
      readonly commandId: string;
    };

export interface CommandPaletteEntry {
  readonly id: string;
  readonly group: CommandPaletteGroupId;
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly keywords: readonly string[];
  readonly shortcut?: readonly string[] | undefined;
  readonly badge?: string | undefined;
  readonly badgeTone?: CommandPaletteBadgeTone | undefined;
  readonly avatar?: string | null | undefined;
  readonly iconKind?: CommandPaletteIconKind | undefined;
  readonly resourceKind?: ResourceRefKind | undefined;
  readonly current?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly action: CommandPaletteAction;
}

export interface CommandPaletteBotInput {
  readonly avatar?: string | null | undefined;
  readonly botId: BotId;
  readonly name: string;
  readonly conversationId: ConversationId | null;
  readonly isMain?: boolean | undefined;
  readonly lifecycle?: "active" | "archived" | "deleting" | "deleted" | undefined;
  readonly statusLabel?: string | undefined;
  readonly statusTone?: CommandPaletteBadgeTone | undefined;
  readonly modelLabel?: string | undefined;
  readonly unreadCount?: number | null | undefined;
  readonly current?: boolean | undefined;
  readonly keywords?: readonly string[] | undefined;
}

export interface CommandPaletteRoomInput {
  readonly roomId: RoomId;
  readonly name: string;
  readonly conversationId: ConversationId;
  readonly memberNames?: readonly string[] | undefined;
  readonly projectName?: string | undefined;
  readonly unreadCount?: number | null | undefined;
  readonly current?: boolean | undefined;
  readonly keywords?: readonly string[] | undefined;
}

export interface CommandPaletteSpaceInput {
  readonly id: string;
  readonly name: string;
  readonly isDefault: boolean;
  readonly isActive: boolean;
  readonly viewCount?: number | undefined;
  readonly keywords?: readonly string[] | undefined;
}

export interface CommandPaletteOpenResourceInput {
  readonly identityKey: string;
  readonly resource: ResourceRef;
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly container: "activity" | "resources";
  readonly paneIndex?: number | undefined;
  readonly isActive?: boolean | undefined;
  readonly keywords?: readonly string[] | undefined;
}

export interface CommandPaletteAutomationInput {
  readonly id: string;
  readonly kind: "rule" | "subscription";
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly statusLabel?: string | undefined;
  readonly statusTone?: CommandPaletteBadgeTone | undefined;
  readonly ruleId?: ObservationRuleId | undefined;
  readonly subscriptionId?: ObservationSubscriptionId | undefined;
  readonly responsibleBotId?: BotId | null | undefined;
  readonly keywords?: readonly string[] | undefined;
}

export interface CommandPaletteSettingsSectionInput {
  readonly row?: SettingsRowId | undefined;
  readonly id: SettingsSectionId;
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly keywords?: readonly string[] | undefined;
}

export interface CommandPaletteOptionalViewInput {
  readonly kind: ResourceRefKind;
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly enabled: boolean;
  readonly resource: ResourceRef;
  readonly shortcut?: readonly string[] | undefined;
  readonly keywords?: readonly string[] | undefined;
}

export interface CommandPaletteCustomCommandInput {
  readonly id: string;
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly shortcut?: readonly string[] | undefined;
  readonly badge?: string | undefined;
  readonly badgeTone?: CommandPaletteBadgeTone | undefined;
  readonly iconKind?: CommandPaletteIconKind | undefined;
  readonly disabled?: boolean | undefined;
  readonly keywords?: readonly string[] | undefined;
}

export interface CommandPaletteDataSource {
  readonly bots?: readonly CommandPaletteBotInput[] | undefined;
  readonly rooms?: readonly CommandPaletteRoomInput[] | undefined;
  readonly spaces?: readonly CommandPaletteSpaceInput[] | undefined;
  readonly openResources?: readonly CommandPaletteOpenResourceInput[] | undefined;
  readonly automations?: readonly CommandPaletteAutomationInput[] | undefined;
  readonly settingsSections?: readonly CommandPaletteSettingsSectionInput[] | undefined;
  readonly optionalViews?: readonly CommandPaletteOptionalViewInput[] | undefined;
  readonly currentTheme?: ExodusThemeId | undefined;
  readonly includeDefaultCommands?: boolean | undefined;
  readonly canCreateBot?: boolean | undefined;
  readonly canCreateRoom?: boolean | undefined;
  readonly canOpenExtensions?: boolean | undefined;
  readonly extraCommands?: readonly CommandPaletteCustomCommandInput[] | undefined;
}

export interface CommandPaletteRankedEntry {
  readonly entry: CommandPaletteEntry;
  readonly score: number;
}

export interface CommandPaletteSearchGroup {
  readonly id: CommandPaletteGroupId;
  readonly entries: readonly CommandPaletteEntry[];
}

export interface CommandPaletteSearchResult {
  readonly query: string;
  readonly groups: readonly CommandPaletteSearchGroup[];
  readonly entries: readonly CommandPaletteEntry[];
  readonly rankedEntries: readonly CommandPaletteRankedEntry[];
  readonly totalCount: number;
}

export interface CommandPaletteActionHandlers {
  readonly onSelectConversation?:
    | ((
        conversationId: ConversationId,
        context:
          | { readonly kind: "bot"; readonly botId: BotId }
          | { readonly kind: "room"; readonly roomId: RoomId },
      ) => void)
    | undefined;
  readonly onSwitchSpace?: ((spaceId: string) => void) | undefined;
  readonly onCreateSpace?: (() => void) | undefined;
  readonly onCreateBot?: (() => void) | undefined;
  readonly onCreateRoom?: (() => void) | undefined;
  readonly onFocusOpenResource?:
    | ((resource: {
        readonly resource: ResourceRef;
        readonly identityKey: string;
        readonly container: "activity" | "resources";
        readonly paneIndex?: number | undefined;
      }) => void)
    | undefined;
  readonly onOpenView?: ((resource: ResourceRef, kind: ResourceRefKind) => void) | undefined;
  readonly onOpenAutomation?:
    | ((automation: {
        readonly automationKind: "rule" | "subscription";
        readonly id: string;
        readonly ruleId?: ObservationRuleId | undefined;
        readonly subscriptionId?: ObservationSubscriptionId | undefined;
        readonly responsibleBotId?: BotId | null | undefined;
      }) => void)
    | undefined;
  readonly onOpenSettings?:
    | ((section?: SettingsSectionId, row?: SettingsRowId) => void)
    | undefined;
  readonly onOpenCapabilities?: (() => void) | undefined;
  readonly onSwitchTheme?: ((theme?: ExodusThemeId) => void) | undefined;
  readonly onExecuteCustomCommand?: ((commandId: string) => void) | undefined;
}

export interface ExodusCommandPaletteProps extends CommandPaletteActionHandlers {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly dataSource: CommandPaletteDataSource;
  readonly shortcutEnabled?: boolean | undefined;
  readonly activeSpaceName?: string | undefined;
  readonly className?: string | undefined;
}

export interface ConnectedExodusCommandPaletteProps extends CommandPaletteActionHandlers {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId?:
    | import("@exodus/contracts/protocol/identity").EnvironmentId
    | null
    | undefined;
  readonly spaceStore?: SpaceStore | undefined;
  readonly interactionStore?: InteractionTargetStore | undefined;
  readonly currentTheme?: ExodusThemeId | undefined;
  readonly optionalViews?: readonly CommandPaletteOptionalViewInput[] | undefined;
  readonly extraCommands?: readonly CommandPaletteCustomCommandInput[] | undefined;
  readonly canOpenExtensions?: boolean | undefined;
  readonly shortcutEnabled?: boolean | undefined;
  readonly onBeforeNavigate?: (() => void) | undefined;
  readonly className?: string | undefined;
}

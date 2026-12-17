// @effect-diagnostics nodeBuiltinImport:off - verifies command-palette stylesheet empty-state collapse on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import {
  emptyObservationProjectionState,
  type ObservationProjectionState,
} from "@exodus/client-runtime/observation";
import {
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import type { EnvironmentProject } from "@exodus/client-runtime/workspace";
import {
  BotId,
  ConversationId,
  EntityVersion,
  EnvironmentId,
  ObservationRuleId,
  ObservationSubscriptionId,
  PositiveInt,
  ProjectId,
  ProviderInstanceId,
  Revision,
  RoomId,
} from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

const mockedConnected = vi.hoisted(() => ({
  environmentId: null as EnvironmentId | null,
  domainState: undefined as DomainProjectionState | undefined,
  observationState: undefined as ObservationProjectionState | undefined,
  projects: [] as ReadonlyArray<Pick<EnvironmentProject, "id" | "title" | "environmentId">>,
}));

vi.mock("~/environments/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/environments/environments")>()),
  usePrimaryEnvironmentId: () => mockedConnected.environmentId,
}));

vi.mock("~/environments/entities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/environments/entities")>()),
  useProjects: () => mockedConnected.projects,
}));

vi.mock("~/environments/exodus", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/environments/exodus")>();
  return {
    ...actual,
    useExodusDomainProjection: () => ({
      status: "ready" as const,
      state: mockedConnected.domainState ?? emptyDomainProjectionState,
      error: null,
    }),
    useExodusObservationProjection: () => ({
      status: "ready" as const,
      state: mockedConnected.observationState ?? emptyObservationProjectionState,
      error: null,
    }),
  };
});

vi.mock("~/ui/overlays/command", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/ui/overlays/command")>();
  return {
    ...actual,
    CommandDialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
      open ? <div data-command-dialog-open="true">{children}</div> : null,
    CommandDialogPopup: ({
      children,
      ...rest
    }: { children: ReactNode } & Record<string, unknown>) => (
      <div role="dialog" {...rest}>
        {children}
      </div>
    ),
  };
});

import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { createSpaceStore } from "~/space/spaceStore";
import { defineViewManifest } from "~/space/viewRegistry";
import { GitBranch } from "~/ui/icons";
import { ConnectedExodusCommandPalette } from "~/shell/command-palette/ConnectedExodusCommandPalette";
import {
  ExodusCommandPalette,
  ExodusCommandPaletteBody,
  useCommandPaletteShortcut,
} from "~/shell/command-palette/ExodusCommandPalette";

initializeGT({
  defaultLocale: "en",
  locales: ["en"],
  loadTranslations: async () => ({}),
});

function renderEn(node: ReactNode) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

const BOT_LIN = BotId.make("bot-lin");
const BOT_ADA = BotId.make("bot-ada");
const CONV_LIN = ConversationId.make("conv-lin");
const CONV_ADA = ConversationId.make("conv-ada");
const CONV_ROOM = ConversationId.make("conv-room");
const ROOM_STUDIO = RoomId.make("room-studio");
const PROJECT_ONE = ProjectId.make("proj-one");
const SUB_DAILY = ObservationSubscriptionId.make("sub-daily");
const RULE_MORNING = ObservationRuleId.make("rule-morning");
const ENV_LOCAL = EnvironmentId.make("env-local");
const T0 = "2026-11-30T00:00:00.000Z";

function createProjectionFixtures(): {
  domainState: DomainProjectionState;
  observationState: ObservationProjectionState;
} {
  const domainState: DomainProjectionState = {
    ...emptyDomainProjectionState,
    bots: {
      [BOT_LIN]: {
        botId: BOT_LIN,
        name: "Lin",
        avatar: "lin",
        identityColor: "terracotta",
        isMain: true,
        lifecycle: "active",
        defaultModel: {
          instanceId: ProviderInstanceId.make("pi"),
          model: "claude-sonnet-4-6",
          effort: null,
        },
        deletionBarrierAt: null,
        version: EntityVersion.make(1),
        createdAt: T0,
        updatedAt: T0,
      },
      [BOT_ADA]: {
        botId: BOT_ADA,
        name: "Ada",
        avatar: "ada",
        identityColor: "sage",
        isMain: false,
        lifecycle: "active",
        defaultModel: null,
        deletionBarrierAt: null,
        version: EntityVersion.make(1),
        createdAt: T0,
        updatedAt: T0,
      },
    },
    conversations: {
      [CONV_LIN]: {
        conversationId: CONV_LIN,
        kind: "main",
        botId: BOT_LIN,
        version: EntityVersion.make(1),
        createdAt: T0,
        updatedAt: T0,
      },
      [CONV_ADA]: {
        conversationId: CONV_ADA,
        kind: "main",
        botId: BOT_ADA,
        version: EntityVersion.make(1),
        createdAt: T0,
        updatedAt: T0,
      },
      [CONV_ROOM]: {
        conversationId: CONV_ROOM,
        kind: "room",
        roomId: ROOM_STUDIO,
        version: EntityVersion.make(1),
        createdAt: T0,
        updatedAt: T0,
      },
    },
    rooms: {
      [ROOM_STUDIO]: {
        roomId: ROOM_STUDIO,
        name: "Study Room",
        conversationId: CONV_ROOM,
        coordinatorBotId: BOT_LIN,
        projectId: PROJECT_ONE,
        nextSeq: PositiveInt.make(1),
        revision: Revision.make(1),
        createdAt: T0,
        updatedAt: T0,
      },
    },
    roomMembers: {
      [JSON.stringify([ROOM_STUDIO, BOT_LIN])]: {
        roomId: ROOM_STUDIO,
        botId: BOT_LIN,
        status: "active",
        revision: Revision.make(1),
        joinedAt: T0,
        removedAt: null,
        updatedAt: T0,
      },
    },
  };

  const observationState: ObservationProjectionState = {
    ...emptyObservationProjectionState,
    subscriptions: {
      [SUB_DAILY]: {
        subscriptionId: SUB_DAILY,
        sourceKind: "schedule",
        targetKey: "morning-brief",
        credentialScopeKey: "local",
        filterDigest: "all",
        ownerKind: "user_private",
        ownerId: "user",
        projectId: null,
        exclusiveBotId: null,
        schedule: { type: "fixed_time", timeOfDay: "09:00" },
        nextDueAt: null,
        status: "active",
        version: EntityVersion.make(1),
        createdAt: T0,
        updatedAt: T0,
      },
    },
    rules: {
      [RULE_MORNING]: {
        ruleId: RULE_MORNING,
        subscriptionId: SUB_DAILY,
        executorKind: "bot_worker",
        responsibleBotId: BOT_LIN,
        targetProjectId: null,
        workflowName: null,
        creatorKind: "user",
        grantId: null,
        grantRevision: null,
        action: {
          schemaVersion: 1,
          executorKind: "bot_worker",
          subject: "Daily reading digest",
          params: {},
          toolIds: [],
          audience: { kind: "user_private" },
        },
        pendingProposal: null,
        resumeAfterSequence: null,
        coalesceWindowMs: 0,
        offlineCatchupEnabled: true,
        maxWakesPerWindow: 4,
        quotaWindowMs: 60_000,
        status: "active",
        version: EntityVersion.make(1),
        createdAt: T0,
        updatedAt: T0,
      },
    },
  };

  return { domainState, observationState };
}

describe("ExodusCommandPalette", () => {
  it("renders structured Exodus groups without native title attributes or legacy ADE entries", () => {
    const html = renderEn(
      <ExodusCommandPaletteBody
        dataSource={{
          bots: [{ botId: BOT_LIN, name: "Lin", conversationId: CONV_LIN, isMain: true }],
          rooms: [
            {
              roomId: ROOM_STUDIO,
              name: "Study Room",
              conversationId: CONV_ROOM,
              memberNames: ["Lin"],
            },
          ],
          spaces: [
            { id: "default", name: "Default", isDefault: true, isActive: true, viewCount: 1 },
          ],
          openResources: [
            {
              identityKey: "git:proj-one",
              resource: { kind: "git", projectId: PROJECT_ONE },
              title: "Git workbench",
              container: "resources",
            },
          ],
          automations: [
            {
              id: RULE_MORNING,
              kind: "rule",
              title: "Daily reading digest",
              ruleId: RULE_MORNING,
            },
          ],
          optionalViews: [
            {
              kind: "attention",
              title: "Pending",
              enabled: true,
              resource: { kind: "attention" },
            },
            {
              kind: "device",
              title: "Devices",
              enabled: false,
              resource: {
                kind: "device",
                hostId: "host-local" as never,
                deviceId: "sim-1" as never,
              },
            },
          ],
          currentTheme: "ember",
        }}
        query=""
        onQueryChange={() => {}}
        onSelectEntry={() => {}}
        activeSpaceName="Default"
      />,
    );

    expect(html).toContain("Bots");
    expect(html).toContain("Rooms");
    expect(html).toContain("Spaces");
    expect(html).toContain("Open resources");
    expect(html).toContain("Automations &amp; subscriptions");
    expect(html).toContain("Settings");
    expect(html).toContain("Commands");
    expect(html).toContain("Lin");
    expect(html).toContain("Study Room");
    expect(html).toContain("Git workbench");
    expect(html).toContain("Daily reading digest");
    expect(html).toContain("Pending");
    expect(html).toContain("Save current layout as new space");
    expect(html).toContain("Open Settings");
    expect(html).toContain("Switch Theme");
    expect(html).toContain("Devices &amp; Connections");
    expect(html).not.toContain(">Devices<");
    expect(html).not.toMatch(/\stitle=/u);
    expect(html).not.toContain("Open terminal drawer");
  });

  it("renders closed vs open state cleanly and never mutates InteractionTargetStore or SpaceStore", () => {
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
          kind: "activity-feed",
          domain: "work",
          title: () => "Activity feed",
          icon: GitBranch,
          containers: ["resources"],
          identityKey: () => "activity-feed:[]",
          persistenceKey: () => "activity-feed:[]",
          defaultEnabled: true,
          disableable: true,
          load: async () => ({ default: () => null }),
        }),
      ],
    });
    const { domainState, observationState } = createProjectionFixtures();
    mockedConnected.environmentId = ENV_LOCAL;
    mockedConnected.domainState = domainState;
    mockedConnected.observationState = observationState;
    mockedConnected.projects = [{ id: PROJECT_ONE, title: "Exodus", environmentId: ENV_LOCAL }];

    try {
      interactionStore.setExplicitTarget({ conversationId: CONV_ADA }, "user-select");
      spaceStore.createSpace({ name: "Focus Space", mode: "default", activate: false });
      spaceStore.addViewToResources({ kind: "git", projectId: PROJECT_ONE });
      spaceStore.addViewToResources({ kind: "activity-feed", filter: {} });
      spaceStore.setViewKindEnabled("git", false);

      const targetBefore = interactionStore.getActiveTarget();
      const spaceBefore = spaceStore.getSnapshot().activeSpaceId;
      const onSelectConversation = vi.fn();
      const onSwitchSpace = vi.fn();

      const closedHtml = renderEn(
        <ConnectedExodusCommandPalette
          open={false}
          onOpenChange={() => {}}
          spaceStore={spaceStore}
          interactionStore={interactionStore}
          onSelectConversation={onSelectConversation}
          onSwitchSpace={onSwitchSpace}
        />,
      );
      expect(closedHtml).toBe("");

      const openHtml = renderEn(
        <ConnectedExodusCommandPalette
          open
          onOpenChange={() => {}}
          spaceStore={spaceStore}
          interactionStore={interactionStore}
          onSelectConversation={onSelectConversation}
          onSwitchSpace={onSwitchSpace}
          optionalViews={[
            {
              kind: "git",
              title: "Git workbench",
              enabled: true,
              resource: { kind: "git", projectId: PROJECT_ONE },
            },
            {
              kind: "attention",
              title: "Pending",
              enabled: true,
              resource: { kind: "attention" },
            },
          ]}
        />,
      );

      expect(openHtml).toContain("Lin");
      expect(openHtml).toContain('data-catalog-id="ada"');
      expect(openHtml).toContain("Study Room");
      expect(openHtml).toContain("Focus Space");
      expect(openHtml).toContain("2 views");
      expect(openHtml).toContain("Daily reading digest");
      expect(openHtml).toContain("schedule: morning-brief");
      expect(openHtml).toContain("Pending");
      expect(openHtml).toContain("Activity feed");
      expect(openHtml).toContain("Right pane");
      expect(openHtml).not.toContain("activity-feed:[]");
      // Disabled optional view kind in SpaceStore is omitted from runnable view commands.
      expect(openHtml).not.toContain('data-entry-group="commands">Git workbench');
      expect(onSelectConversation).not.toHaveBeenCalled();
      expect(onSwitchSpace).not.toHaveBeenCalled();
      expect(interactionStore.getActiveTarget()).toBe(targetBefore);
      expect(spaceStore.getSnapshot().activeSpaceId).toBe(spaceBefore);
    } finally {
      spaceStore.dispose();
    }
  });

  it("renders empty state when search matches nothing", () => {
    const html = renderEn(
      <ExodusCommandPalette
        open
        onOpenChange={() => {}}
        dataSource={{ includeDefaultCommands: false, settingsSections: [] }}
      />,
    );
    expect(html).toContain("No matching bots, rooms, spaces, or commands.");
  });

  it("exports useCommandPaletteShortcut for shell mounting and collapses empty state slot when items exist", () => {
    expect(useCommandPaletteShortcut).toBeTypeOf("function");
    const css = NodeFS.readFileSync(
      NodePath.resolve(
        import.meta.dirname,
        "../../../src/shell/command-palette/command-palette.css",
      ),
      "utf8",
    );
    expect(css).toContain('[data-slot="command-palette-empty"]:empty');
    expect(css).toContain("display: none");
  });
});

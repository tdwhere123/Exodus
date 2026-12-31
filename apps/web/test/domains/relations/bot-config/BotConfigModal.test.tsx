import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { botAppearanceKey } from "@exodus/contracts/bot";
import { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { BotConfigModal } from "~/domains/relations/bot-config/BotConfigModal";
import { isPermanentDeleteConfirmDisabled } from "~/domains/relations/bot-config/BotConfigSections";
import { ConnectedBotConfigModal } from "~/domains/relations/bot-config/ConnectedBotConfigModal";
import { CreateBotModal } from "~/domains/relations/bot-config/CreateBotModal";
import { CreateRoomModal } from "~/domains/relations/bot-config/CreateRoomModal";
import type { BotConfigModalProps } from "~/domains/relations/bot-config/botConfigTypes";

const atomCommandCalls: unknown[] = [];

vi.mock("~/ui/overlays/dialog", () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
    open ? <div data-dialog-open="true">{children}</div> : null,
  DialogPopup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: ReactNode }) => <header>{children}</header>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  DialogDescription: ({ children }: { children: ReactNode }) => <p>{children}</p>,
  DialogClose: ({ render }: { render: ReactNode }) => <>{render}</>,
}));

vi.mock("~/environments/exodus", () => ({
  exodusStreams: {
    personaCurrent: { _tag: "personaCurrent" },
    personaHistory: { _tag: "personaHistory" },
    lifecycleArchiveImpact: { _tag: "lifecycleArchiveImpact" },
    lifecycleDeletionJob: { _tag: "lifecycleDeletionJob" },
  },
  newExodusRequestId: () => "req-test",
  useExodusDomainProjection: () => ({ status: "ready", state: emptyDomainProjectionState }),
  useExodusDispatchCommand: () => vi.fn(),
}));

vi.mock("~/environments/environments", () => ({
  useEnvironmentProviders: () => new Map(),
}));

vi.mock("~/environments/entities", () => ({
  useProjects: () => [],
}));

vi.mock("~/rpc/atomHooks", () => ({
  useAtomCommand: () => (arg: unknown) => {
    atomCommandCalls.push(arg);
    return Promise.resolve({ _tag: "Success", value: {} });
  },
}));

beforeAll(async () => {
  await initializeGT({
    defaultLocale: "en",
    locales: ["en"],
    loadTranslations: async () => ({}),
  });
});

function makeProps(overrides: Partial<BotConfigModalProps> = {}): BotConfigModalProps {
  return {
    open: true,
    onOpenChange: () => {},
    bot: {
      id: "bot-lin",
      displayName: "Lin",
      avatarId: "ada",
      modelId: "claude-sonnet-4-6",
      effortId: "medium",
      modelReady: true,
      archived: false,
    },
    models: [{ id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" }],
    efforts: [
      { id: "low", name: "Low" },
      { id: "medium", name: "Medium" },
    ],
    projects: [{ id: "proj-1", name: "Exodus", pathHint: "~/vibe/Exodus", access: null }],
    globalSkills: {
      state: "ready",
      skills: [{ id: "skill-commit", name: "Commit", enabled: true }],
    },
    projectSkills: { state: "empty" },
    persona: {
      self_agreement: {
        body: "Keep code concise.",
        revision: "r3",
        updatedLabel: "Today",
        hasPrevious: true,
        history: [
          {
            id: "r2",
            label: "Revision r2",
            content: "Previous agreement body.",
          },
        ],
      },
      self_habits: {
        body: "",
        revision: "r1",
        updatedLabel: "Today",
        hasPrevious: false,
        history: [],
      },
    },
    deletionImpact: "Archiving keeps history.",
    onNameChange: () => {},
    onPickAvatar: () => {},
    onSelectModel: () => {},
    onSelectEffort: () => {},
    onToggleProjectGrant: () => {},
    onToggleSkill: () => {},
    onRevertPersona: () => {},
    onResetPersona: () => {},
    onArchiveBot: () => {},
    onRestoreBot: () => {},
    onDeleteBot: () => {},
    ...overrides,
  };
}

function renderTree(element: ReactNode) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {element}
    </GTProvider>,
  );
}

it("shows the vacant main position with an explicit assignment action and never assigns on render", () => {
  const onSetMainBot = vi.fn();
  const html = renderTree(<BotConfigModal {...makeProps({ mainBotVacant: true, onSetMainBot })} />);
  expect(html).toContain("No main Bot is assigned.");
  expect(html).toContain("Restoring a Bot does not assign it automatically.");
  expect(html).toContain("Set as main");
  expect(onSetMainBot).not.toHaveBeenCalled();
  const assigned = renderTree(
    <BotConfigModal {...makeProps({ mainBotVacant: false, onSetMainBot })} />,
  );
  expect(assigned).not.toContain("No main Bot is assigned.");
});

const renderModal = (overrides: Partial<BotConfigModalProps> = {}) =>
  renderTree(<BotConfigModal {...makeProps(overrides)} />);

describe("BotConfigModal", () => {
  it("groups the Bot defaults with identity and project access without opening the avatar library", () => {
    const html = renderModal({
      bot: {
        ...makeProps().bot,
        modelReady: false,
      },
    });
    expect(html).toContain("Bot settings");
    expect(html).not.toContain("Configure Lin");
    expect(html).toContain("Change avatar");
    expect(html).toContain("Model not ready");
    expect(html).toContain("Reasoning effort");
    expect(html).toContain("Default model");
    expect(html).toContain("Project access");
    expect(html).not.toContain('data-relation="portrait-picker"');
    expect(html.match(/data-slot="portrait-stage"/g)).toHaveLength(1);
    expect(html).not.toContain("Long-term memory");
    expect(html).not.toContain("Alaya");
  });

  it("retains missing model & effort labels when retired from provider catalog", () => {
    const html = renderModal({
      bot: {
        ...makeProps().bot,
        modelId: "retired-model",
        effortId: "high",
      },
      efforts: [{ id: "high", name: "High effort" }],
    });
    expect(html).toContain(">retired-model<");
    expect(html).toContain(">High effort<");
  });

  it("describes the default read-only history capability without a control", () => {
    const html = renderModal({ initialSection: "more" });
    expect(html).toContain("History inspection");
    expect(html).toContain("Enabled by default");
    expect(html).toContain("its own conversations, Forks, and active Rooms");
    expect(html).toContain("Workers do not inherit this access.");
    expect(html).not.toContain('role="switch"');
  });

  it("explains why a reused look blocks restore until the active Bot changes it", () => {
    const props = {
      initialSection: "more" as const,
      bot: { ...makeProps().bot, archived: true, avatar: "look1:clara:0000031" },
    };
    const blocked = renderModal({
      ...props,
      occupiedLooks: new Set([botAppearanceKey("look1:clara:0000030")!]),
    });
    expect(blocked).toContain("Change its appearance before restoring this Bot.");
    const available = renderModal({
      ...props,
      occupiedLooks: new Set([botAppearanceKey("clara")!]),
    });
    expect(available).not.toContain("Change its appearance before restoring this Bot.");
  });

  it("renders Project access section with grant levels and read-only note when archived", () => {
    const activeHtml = renderModal({ initialSection: "access" });
    expect(activeHtml).toContain("~/vibe/Exodus");
    expect(activeHtml).toContain("No access");

    const archivedHtml = renderModal({
      initialSection: "access",
      bot: { ...makeProps().bot, archived: true },
    });
    expect(archivedHtml).toContain("Restore this Bot to change project access.");
    expect(archivedHtml).toContain("disabled");

    const archivedGeneral = renderModal({
      initialSection: "general",
      bot: { ...makeProps().bot, archived: true },
    });
    expect(archivedGeneral).toContain(
      "This Bot is read-only while archived or deleting. Restore it in More to edit.",
    );
    expect(archivedGeneral).toContain('disabled=""');

    const archivedPersona = renderModal({
      initialSection: "persona",
      bot: { ...makeProps().bot, archived: true },
    });
    expect(archivedPersona).toContain('disabled="">Revert to previous</button>');
    expect(archivedPersona).toContain('disabled="">Reset to empty</button>');
  });

  it("mounts the independent catalog refresh only in the Skills section", () => {
    const refresh = <span>Scoped catalog refresher</span>;
    expect(renderModal({ initialSection: "general", skillCatalogRefresh: refresh })).not.toContain(
      "Scoped catalog refresher",
    );
    expect(renderModal({ initialSection: "skills", skillCatalogRefresh: refresh })).toContain(
      "Scoped catalog refresher",
    );
  });

  it("renders all 5 SkillsSnapshot states cleanly (loading, stale, empty, unavailable, ready)", () => {
    const loadingHtml = renderModal({
      initialSection: "skills",
      globalSkills: { state: "loading" },
      projectSkills: { state: "loading" },
    });
    expect(loadingHtml).toContain("Loading skills…");

    const staleHtml = renderModal({
      initialSection: "skills",
      globalSkills: {
        state: "stale",
        note: "Skill catalog refresh pending.",
        skills: [
          {
            id: "pi:commit",
            name: "Commit",
            enabled: true,
            shadowedByName: "Repo Commit",
            providerEnabled: false,
          },
        ],
      },
      projectSkills: { state: "empty" },
    });
    expect(staleHtml).toContain("skills-stale-note");
    expect(staleHtml).toContain("Skill catalog refresh pending.");
    expect(staleHtml).toContain("Overridden by project skill Repo Commit · Disabled in Pi");
    expect(staleHtml).toContain("No skills found");

    const unavailableHtml = renderModal({
      initialSection: "skills",
      globalSkills: { state: "unavailable", reason: "Directory missing" },
      projectSkills: { state: "empty" },
    });
    expect(unavailableHtml).toContain("Skills unavailable");
    expect(unavailableHtml).toContain("Directory missing");
    expect(unavailableHtml.match(/No skills found/g)?.length).toBe(1);
    expect(unavailableHtml).not.toContain('role="switch"');
  });

  it("keeps Persona revision history collapsed by default and supports paginated lazy-loaded history", () => {
    const collapsedHtml = renderModal({ initialSection: "persona" });
    expect(collapsedHtml).not.toContain("Managed autonomously by this Bot through conversation.");
    expect(collapsedHtml).toContain("Long-Term Agreements");
    expect(collapsedHtml).not.toContain("Self-Identity &amp; Habits");
    expect(collapsedHtml).toContain("Keep code concise.");
    expect(collapsedHtml).toContain("Revision r3");
    expect(collapsedHtml).toContain("Revision history");
    expect(collapsedHtml).toContain('aria-expanded="false"');
    expect(collapsedHtml).not.toContain("Previous agreement body.");
    expect(collapsedHtml).toContain("Revert to previous");
    expect(collapsedHtml).toContain("Reset to empty");
    expect(collapsedHtml).toContain('data-variant="secondary"');
    expect(collapsedHtml).not.toContain('data-variant="outline"');

    const expandedHtml = renderModal({
      initialSection: "persona",

      persona: {
        self_agreement: {
          ...makeProps().persona.self_agreement,
          defaultHistoryOpen: true,
          hasMoreHistory: true,
          loadingHistory: false,
          historyError: "Older page unavailable.",
          onLoadMoreHistory: () => {},
          onInspectHistoryEntry: () => {},
          history: [
            { id: "r2", label: "Revision r2", defaultOpen: true, contentLoading: true },
            { id: "r1", label: "Revision r1", defaultOpen: true, contentError: "Revision missing" },
          ],
        },
      },
    });
    const loading = renderModal({ initialSection: "persona", personaLoading: true });
    expect(loading).toContain("Loading…");
    expect(loading).not.toContain("Keep code concise.");
    const failed = renderModal({
      initialSection: "persona",
      personaError: "Failed to load latest agreement.",
    });
    expect(failed).toContain("Failed to load latest agreement.");
    expect(failed).not.toContain("Reset to empty");
    expect(expandedHtml).toContain("Loading revision…");
    expect(expandedHtml).toContain("Revision missing");
    expect(expandedHtml).toContain("Older page unavailable.");
    expect(expandedHtml).toContain("Load older revisions");
  });

  it("renders Lifecycle handover blockers, Restore button when archived, and deletion cleanup progress", () => {
    const activeHandoverHtml = renderModal({
      initialSection: "more",
      lifecycleBlockers: {
        returnsToOnboarding: true,
        requiresMainSuccessor: true,
        candidateSuccessorBots: [{ id: "bot-2", name: "Kestrel" }],
        coordinatorRooms: [
          {
            roomId: "room-1",
            roomName: "Design Review",
            candidateSuccessorBots: [{ id: "bot-2", name: "Kestrel" }],
          },
          {
            roomId: "room-2",
            roomName: "Solo Room",
            candidateSuccessorBots: [],
          },
        ],
        activeWorkItemCount: 2,
        pendingRoomDeliveryCount: 1,
        activeObservationRuleCount: 3,
        exclusiveSubscriptionCount: 1,
      },
    });
    expect(activeHandoverHtml).toContain("returns Exodus to initial onboarding");
    expect(activeHandoverHtml).toContain("Main Bot successor");
    expect(activeHandoverHtml).toContain("Coordinator for Design Review");
    expect(activeHandoverHtml).toContain("No other active member in Solo Room");
    expect(activeHandoverHtml).toContain(
      "Active work items or pending Room deliveries block archiving",
    );
    expect(activeHandoverHtml).toContain(
      "Archiving pauses 3 automation rules and 1 exclusive subscriptions.",
    );

    const archivedHtml = renderModal({
      initialSection: "more",
      bot: { ...makeProps().bot, archived: true, lifecycle: "archived" },
    });
    expect(archivedHtml).toContain("Restore");
    expect(archivedHtml).not.toContain("Archive Bot");
    expect(archivedHtml).toContain("Archiving keeps history.");
    expect(archivedHtml).toContain("Delete permanently");
    expect(archivedHtml).toContain('data-variant="secondary"');
    expect(archivedHtml).toContain('data-variant="ghost-destructive"');
    expect(archivedHtml).not.toContain('data-variant="outline"');

    const deletingHtml = renderModal({
      initialSection: "more",
      bot: { ...makeProps().bot, lifecycle: "deleting" },
      lifecycleBlockers: {
        requiresMainSuccessor: false,
        candidateSuccessorBots: [],
        coordinatorRooms: [],
        deletionProgress: {
          status: "failed_retryable",
          percentComplete: 60,
          completedSteps: 3,
          totalSteps: 5,
          currentStep: "cleanup_persona",
          isRetryable: true,
          canResume: true,
          lastError: "Disk busy",
        },
        onResumeDeletionCleanup: () => {},
      },
    });
    expect(deletingHtml).toContain('role="progressbar"');
    expect(deletingHtml).toContain('aria-valuenow="60"');
    expect(deletingHtml).toContain("60%");
    expect(deletingHtml).toContain("Removing Bot records");
    expect(deletingHtml).toContain("Disk busy");
    expect(deletingHtml).toContain("Resume cleanup");
    expect(deletingHtml).not.toContain("Delete permanently");

    const loadingImpactHtml = renderModal({
      initialSection: "more",
      lifecycleBlockers: {
        loadingImpact: true,
        requiresMainSuccessor: false,
        candidateSuccessorBots: [],
        coordinatorRooms: [],
      },
    });
    expect(loadingImpactHtml).toContain("Checking archive impact…");
    expect(loadingImpactHtml).toMatch(/<button[^>]*disabled=""[^>]*>Archive Bot<\/button>/);
    expect(
      isPermanentDeleteConfirmDisabled(
        {
          loadingImpact: true,
          requiresMainSuccessor: false,
          candidateSuccessorBots: [],
          coordinatorRooms: [],
        },
        false,
      ),
    ).toBe(true);
    expect(
      isPermanentDeleteConfirmDisabled(
        {
          loadingImpact: false,
          requiresMainSuccessor: true,
          candidateSuccessorBots: [],
          coordinatorRooms: [],
        },
        true,
      ),
    ).toBe(true);
    expect(
      isPermanentDeleteConfirmDisabled(
        {
          loadingImpact: false,
          requiresMainSuccessor: false,
          candidateSuccessorBots: [],
          coordinatorRooms: [],
        },
        false,
      ),
    ).toBe(false);
  });
});

describe("Creation dialogs", () => {
  it("offers no-model Bot creation without initial persona or template inputs", () => {
    const html = renderTree(
      <CreateBotModal open onOpenChange={vi.fn()} onCreate={vi.fn()} models={[]} />,
    );
    expect(html).toContain("No default model");
    expect(html).toContain("Choose a model before chatting.");
    expect(html).toContain("Upload portrait");
    expect(html).toContain('data-variant="secondary"');
    expect(html).not.toContain('data-variant="outline"');
    expect(html).not.toContain("Initial persona");
    expect(html).not.toContain("<textarea");
    expect(html).toMatch(/<button[^>]*(?=[^>]*type="submit")(?=[^>]*disabled)/);
  });

  it("starts with unchecked members, an empty coordinator and no mounted project", () => {
    const base = makeProps();
    const html = renderTree(
      <CreateRoomModal
        open
        onOpenChange={vi.fn()}
        onCreate={vi.fn()}
        bots={[base.bot]}
        projects={base.projects}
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

describe("ConnectedBotConfigModal", () => {
  it("renders nothing and invokes zero commands while closed", () => {
    atomCommandCalls.length = 0;
    const html = renderTree(
      <ConnectedBotConfigModal
        open={false}
        onOpenChange={() => {}}
        environmentId={EnvironmentId.make("env-1")}
        botId={BotId.make("bot-1")}
      />,
    );
    expect(html).toBe("");
    expect(atomCommandCalls).toEqual([]);
  });

  it("renders missing-bot feedback when opened for an absent bot", () => {
    const html = renderTree(
      <ConnectedBotConfigModal
        open={true}
        onOpenChange={() => {}}
        environmentId={EnvironmentId.make("env-1")}
        botId={BotId.make("bot-missing")}
      />,
    );
    expect(html).toContain("Bot settings");
    expect(html).toContain("Bot was not found.");
  });
});

import {
  grantKey,
  applyDomainProjectionStreamItem,
  emptyDomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import {
  BotArchiveImpact,
  BotDeletionJobProgress,
  BotSkillConfig,
  PersonaBotDocuments,
  PersonaHistoryEntry,
  emptyPersonaDocument,
} from "@exodus/contracts/bot";
import { ForkProjection, Room, RoomMember } from "@exodus/contracts/conversation";
import { PI_DRIVER_KIND, SkillId } from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import { CommandError, CommandReceipt } from "@exodus/contracts/protocol/command";
import {
  Bot,
  BotId,
  BotProjectGrant,
  EntityVersion,
  EnvironmentId,
  ExecutionBindingProjection,
  ProjectId,
  ProviderInstanceId,
  Revision,
  RoomId,
} from "@exodus/contracts/protocol/identity";
import {
  DomainProjectionStreamItem,
  ProjectionCursor,
} from "@exodus/contracts/protocol/projection";
import { Schema } from "effect";
import * as Cause from "effect/Cause";
import { initializeGT } from "gt-react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import {
  formatDeletionStepLabel,
  mapDomainBotToConfigView,
  resolveDefaultModelSelection,
  type ProjectSummaryInput,
} from "~/domains/relations/bot-config/botConfigAdapter";
import { resolveBotSkillScope } from "~/domains/relations/bot-config/botSkillScope";
import { mapDomainProjectionToCompanionBot } from "~/domains/relations/companion/companionProjection";
import {
  buildArchiveWithHandoverEnvelopes,
  buildPermanentDeleteWithHandoverEnvelopes,
  buildRenameBotEnvelope,
  buildResetPersonaEnvelope,
  buildRestoreBotEnvelope,
  buildResumeDeletionCleanupEnvelope,
  buildRevertPersonaEnvelope,
  buildToggleProjectGrantEnvelope,
  buildToggleSkillEnvelope,
  buildUpdateAvatarEnvelope,
  buildUpdateDefaultModelEnvelope,
  formatBotConfigFailureCause,
  formatCommandReceiptError,
  parsePersonaRevision,
} from "~/domains/relations/bot-config/botConfigCommands";

const decodeSyncForkProjection = Schema.decodeSync(ForkProjection);
const decodeSyncExecutionBindingProjection = Schema.decodeSync(ExecutionBindingProjection);

const ISO = "2026-11-30T10:00:00.000Z";
const BOT_MAIN = BotId.make("bot-main");
const BOT_HELPER = BotId.make("bot-helper");
const BOT_ARCHIVED = BotId.make("bot-archived");
const BOT_DELETING = BotId.make("bot-deleting");
const PROJ_APP = ProjectId.make("proj-app");
const PROJ_DOCS = ProjectId.make("proj-docs");
const PROJ_SCRATCH = ProjectId.make("proj-scratch");
const ROOM_ALPHA = RoomId.make("room-alpha");
const INSTANCE_PI_PRIMARY = ProviderInstanceId.make("pi-default");
const INSTANCE_PI_WORK = ProviderInstanceId.make("pi-work");

const decodeBot = Schema.decodeUnknownSync(Bot);
const decodeRoom = Schema.decodeUnknownSync(Room);
const decodeRoomMember = Schema.decodeUnknownSync(RoomMember);
const decodeGrant = Schema.decodeUnknownSync(BotProjectGrant);
const decodeSkillConfig = Schema.decodeUnknownSync(BotSkillConfig);
const decodeArchiveImpact = Schema.decodeUnknownSync(BotArchiveImpact);
const decodeDeletionProgress = Schema.decodeUnknownSync(BotDeletionJobProgress);
const decodePersonaDocs = Schema.decodeUnknownSync(PersonaBotDocuments);
const decodePersonaHistoryEntry = Schema.decodeUnknownSync(PersonaHistoryEntry);
const decodeCommandError = Schema.decodeUnknownSync(CommandError);
const decodeStreamItem = Schema.decodeUnknownSync(DomainProjectionStreamItem);
const decodeCursor = Schema.decodeUnknownSync(ProjectionCursor);

const SKILL_USER_COMMIT = SkillId.make("skill-user-commit");

function makeProvider(
  overrides: Partial<ServerProvider> & { instanceId?: ProviderInstanceId } = {},
): ServerProvider {
  return {
    provider: PI_DRIVER_KIND,
    driver: PI_DRIVER_KIND,
    instanceId: overrides.instanceId ?? INSTANCE_PI_PRIMARY,
    displayName: overrides.displayName ?? "Pi Default",
    enabled: overrides.enabled ?? true,
    installed: overrides.installed ?? true,
    status: overrides.status ?? "ready",
    availability: overrides.availability ?? "available",
    auth: overrides.auth ?? { status: "authenticated", type: "pi" },
    checkedAt: overrides.checkedAt ?? ISO,
    models: overrides.models ?? [
      {
        slug: "anthropic/claude-sonnet-4-6",
        name: "Claude Sonnet 4.6",
        isCustom: false,
        capabilities: null,
      },
    ],
    slashCommands: overrides.slashCommands ?? [],
    skills: overrides.skills ?? [],
    ...overrides,
  } as ServerProvider;
}

function makeProjectionState(opts?: {
  bots?: ReadonlyArray<ReturnType<typeof decodeBot>>;
  grants?: ReadonlyArray<ReturnType<typeof decodeGrant>>;
  skillConfigs?: ReadonlyArray<ReturnType<typeof decodeSkillConfig>>;
  rooms?: ReadonlyArray<ReturnType<typeof decodeRoom>>;
  roomMembers?: ReadonlyArray<ReturnType<typeof decodeRoomMember>>;
}) {
  return applyDomainProjectionStreamItem(
    emptyDomainProjectionState,
    decodeStreamItem({
      kind: "snapshot",
      page: 0,
      last: true,
      snapshot: {
        cursor: decodeCursor({ streamId: "stream-1", sequence: 10 }),
        bots: opts?.bots ?? [],
        grants: opts?.grants ?? [],
        conversations: [],
        bindings: [],
        currentBindings: [],
        skillConfigs: opts?.skillConfigs ?? [],
        rooms: opts?.rooms ?? [],
        roomMembers: opts?.roomMembers ?? [],
        projectGrantRequests: [],
        automationReports: [],
      },
    }),
  );
}

const sampleProjects: ReadonlyArray<ProjectSummaryInput> = [
  { id: PROJ_APP, title: "Exodus App", workspaceRoot: "/work/exodus" },
  { id: PROJ_DOCS, title: "Field Notes", workspaceRoot: "/work/notes" },
  { id: PROJ_SCRATCH, title: "Scratch", workspaceRoot: "/tmp/scratch", isScratch: true },
];

beforeAll(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(ISO));
  await initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });
});

afterAll(() => {
  vi.useRealTimers();
});

describe("mapDomainBotToConfigView", () => {
  it("shows only the active Fork's Pi and project Skills without changing the Bot's default model", () => {
    const mainModel = {
      instanceId: INSTANCE_PI_PRIMARY,
      model: "anthropic/claude-sonnet-4-6",
      effort: null,
    };
    const forkModel = { ...mainModel, instanceId: INSTANCE_PI_WORK };
    const bot = decodeBot({
      botId: BOT_MAIN,
      name: "Lin",
      avatar: "ada",
      identityColor: "sage",
      defaultModel: mainModel,
      lifecycle: "active",
      deletionBarrierAt: null,
      isMain: true,
      version: 1,
      createdAt: ISO,
      updatedAt: ISO,
    });
    const grant = decodeGrant({
      botId: BOT_MAIN,
      projectId: PROJ_DOCS,
      status: "active",
      revision: 1,
      createdAt: ISO,
      updatedAt: ISO,
    });
    const fork = decodeSyncForkProjection({
      forkConversationId: "fork-skill-context",
      botId: BOT_MAIN,
      originConversationId: "main-skill-context",
      originBindingId: "main-binding",
      originThreadId: "main-thread",
      originCutRunId: null,
      originTurnItemId: null,
      originDisplayOrder: null,
      mode: "summary_continuation",
      projectId: PROJ_DOCS,
      bindingId: "fork-binding",
      threadId: "fork-thread",
      modelOverride: forkModel,
      handoffId: null,
      title: "Notes Fork",
      status: "active",
      failureReason: null,
      version: 1,
      createdAt: ISO,
      updatedAt: ISO,
    });
    const forkBinding = decodeSyncExecutionBindingProjection({
      bindingId: fork.bindingId,
      conversationId: fork.forkConversationId,
      botId: BOT_MAIN,
      kind: "bot_fork",
      generation: 1,
      projectId: PROJ_DOCS,
      threadId: fork.threadId,
      version: 1,
      createdAt: ISO,
      updatedAt: ISO,
      status: "valid",
      invalidationReason: null,
    });
    const projected = makeProjectionState({ bots: [bot], grants: [grant] });
    const state = {
      ...projected,
      forks: { [fork.forkConversationId]: fork },
      bindings: { [fork.bindingId]: forkBinding },
    };
    const mainGlobal = {
      name: "Main global",
      path: "/main-global/SKILL.md",
      scope: "user",
      enabled: true,
    };
    const forkGlobal = {
      name: "Fork global",
      path: "/fork-global/SKILL.md",
      scope: "user",
      enabled: true,
    };
    const mainProject = {
      name: "Main repo",
      path: "/work/exodus/skill/SKILL.md",
      scope: "project",
      enabled: true,
    };
    const forkProject = {
      name: "Notes repo",
      path: "/work/notes/skill/SKILL.md",
      scope: "project",
      enabled: true,
    };
    const providers = [
      makeProvider({
        skills: [mainGlobal],
        workspaceSnapshots: [
          {
            cwd: "/work/exodus",
            checkedAt: ISO,
            skills: [mainGlobal, mainProject],
            slashCommands: [],
          },
        ],
      }),
      makeProvider({
        instanceId: INSTANCE_PI_WORK,
        skills: [forkGlobal],
        workspaceSnapshots: [
          {
            cwd: "/work/notes",
            checkedAt: ISO,
            skills: [forkGlobal, forkProject],
            slashCommands: [],
          },
        ],
      }),
    ];
    const input = { state, bot, forkId: fork.forkConversationId, mainProjectId: PROJ_APP };
    const skillScope = resolveBotSkillScope(input);
    expect(skillScope).toEqual({ projectId: PROJ_DOCS, modelSelection: forkModel });
    expect(resolveBotSkillScope({ ...input, forkId: undefined })).toEqual({
      projectId: PROJ_APP,
      modelSelection: mainModel,
    });
    const viewInput = {
      domainState: state,
      botId: BOT_MAIN,
      providers,
      projects: sampleProjects,
      activeProjectId: PROJ_APP,
    };
    const view = mapDomainBotToConfigView({ ...viewInput, skillScope });
    expect(view?.bot.modelId).toBe(`${INSTANCE_PI_PRIMARY}::${mainModel.model}`);
    expect(view?.globalSkills).toMatchObject({ state: "ready", skills: [{ name: "Fork global" }] });
    expect(view?.projectSkills).toMatchObject({ state: "ready", skills: [{ name: "Notes repo" }] });
    const companion = mapDomainProjectionToCompanionBot({ ...viewInput, skillScope });
    expect(companion?.skills.map((skill) => skill.name)).toEqual(["Fork global", "Notes repo"]);

    expect(resolveBotSkillScope({ ...input, state: { ...state, grants: {} } })).toEqual(skillScope);
    const revoked = {
      ...state,
      grants: { [grantKey(BOT_MAIN, PROJ_DOCS)]: { ...grant, status: "revoked" as const } },
    };
    const unresolved = resolveBotSkillScope({ ...input, state: revoked });
    expect(unresolved).toBeNull();
    expect(mapDomainBotToConfigView({ ...viewInput, skillScope: unresolved })).toMatchObject({
      globalSkills: { state: "loading" },
      projectSkills: { state: "loading" },
    });
    expect(
      mapDomainProjectionToCompanionBot({ ...viewInput, skillScope: unresolved }),
    ).toMatchObject({
      skills: [],
      skillsStatus: "loading",
    });

    const missingForkSnapshot = [providers[0]!, { ...providers[1]!, workspaceSnapshots: [] }];
    expect(
      mapDomainBotToConfigView({ ...viewInput, providers: missingForkSnapshot, skillScope })
        ?.projectSkills,
    ).toEqual({ state: "loading" });
    expect(
      mapDomainProjectionToCompanionBot({
        ...viewInput,
        providers: missingForkSnapshot,
        skillScope,
      }),
    ).toMatchObject({ skills: [], skillsStatus: "loading" });
  });

  it("returns null when the bot is not in the domain projection", () => {
    expect(
      mapDomainBotToConfigView({
        domainState: makeProjectionState(),
        botId: BOT_MAIN,
        providers: [],
        projects: sampleProjects,
        activeProjectId: null,
      }),
    ).toBeNull();
  });

  it("maps identity, duplicate-slug model IDs, readiness, active grants (excluding scratch), and persona history", () => {
    const mainBot = decodeBot({
      botId: BOT_MAIN,
      name: "Lin",
      avatar: "ada",
      identityColor: "sage",
      defaultModel: {
        instanceId: INSTANCE_PI_WORK,
        model: "anthropic/claude-sonnet-4-6",
        effort: "high",
      },
      lifecycle: "active",
      deletionBarrierAt: null,
      isMain: true,
      version: 3,
      createdAt: ISO,
      updatedAt: ISO,
    });
    const activeGrant = decodeGrant({
      botId: BOT_MAIN,
      projectId: PROJ_APP,
      status: "active",
      revision: 2,
      createdAt: ISO,
      updatedAt: ISO,
    });
    const revokedGrant = decodeGrant({
      botId: BOT_MAIN,
      projectId: PROJ_DOCS,
      status: "revoked",
      revision: 4,
      createdAt: ISO,
      updatedAt: ISO,
    });
    const providers = [
      makeProvider({
        instanceId: INSTANCE_PI_PRIMARY,
        displayName: "Pi Personal",
        models: [
          {
            slug: "anthropic/claude-sonnet-4-6",
            name: "Claude Sonnet 4.6",
            isCustom: false,
            capabilities: null,
          },
        ],
      }),
      makeProvider({
        instanceId: INSTANCE_PI_WORK,
        displayName: "Pi Work",
        checkedAt: ISO,
        models: [
          {
            slug: "anthropic/claude-sonnet-4-6",
            name: "Claude Sonnet 4.6",
            isCustom: false,
            capabilities: null,
          },
          { slug: "openai/gpt-5.4", name: "GPT 5.4", isCustom: false, capabilities: null },
        ],
        skills: [
          {
            name: "commit",
            displayName: "Commit Helper",
            description: "Creates clean commits",
            path: "/home/.pi/skills/commit/SKILL.md",
            scope: "user",
            enabled: true,
          },
        ],
        workspaceSnapshots: [
          {
            cwd: "/work/exodus",
            checkedAt: ISO,
            slashCommands: [],
            skills: [
              {
                name: "commit",
                displayName: "Repo Commit",
                description: "Project commit rules",
                path: "/work/exodus/.pi/skills/commit/SKILL.md",
                scope: "project",
                enabled: true,
              },
            ],
          },
        ],
      }),
    ];

    const docs = decodePersonaDocs({
      publicBaseline: emptyPersonaDocument({ kind: "public_baseline" }),
      aboutMe: emptyPersonaDocument({ kind: "about_me" }),
      selfAgreement: {
        selector: { kind: "self_agreement", botId: BOT_MAIN },
        revision: 3,
        content: "Keep responses concise.",
        digest: "b".repeat(64),
        byteLength: 23,
        charLength: 23,
        updatedAt: ISO,
        triggerSource: "bot_self_agreement",
        sourceRef: null,
        previousRevision: 2,
        integrity: "ok",
      },
      selfHabits: emptyPersonaDocument({ kind: "self_habits", botId: BOT_MAIN }),
    });
    const historyEntry = decodePersonaHistoryEntry({
      revision: 2,
      previousRevision: 1,
      digest: "d".repeat(64),
      byteLength: 10,
      charLength: 10,
      createdAt: ISO,
      triggerSource: "bot_self_agreement",
      sourceRef: null,
    });

    const view = mapDomainBotToConfigView({
      domainState: makeProjectionState({ bots: [mainBot], grants: [activeGrant, revokedGrant] }),
      botId: BOT_MAIN,
      providers,
      projects: sampleProjects,
      activeProjectId: PROJ_APP,
      personaDocs: {
        documents: docs,
        historyByKind: {
          self_agreement: {
            entries: [historyEntry],
            hasMore: true,
            loading: false,
            loadingRevisions: { "2": true },
          },
        },
      },
    });

    expect(view).not.toBeNull();
    expect(view!.bot.displayName).toBe("Lin");
    expect(view!.bot.avatarId).toBe("ada");
    expect(view!.bot.modelId).toBe(`${INSTANCE_PI_WORK}::anthropic/claude-sonnet-4-6`);
    expect(view!.bot.effortId).toBe("high");
    expect(view!.bot.modelReady).toBe(true);
    expect(view!.models.map((m) => m.id)).toEqual([
      `${INSTANCE_PI_PRIMARY}::anthropic/claude-sonnet-4-6`,
      `${INSTANCE_PI_WORK}::anthropic/claude-sonnet-4-6`,
      "openai/gpt-5.4",
    ]);
    expect(view!.projects).toEqual([
      { id: PROJ_APP, name: "Exodus App", pathHint: "/work/exodus", access: "read" },
      { id: PROJ_DOCS, name: "Field Notes", pathHint: "/work/notes", access: null },
    ]);
    expect(view!.globalSkills.state).toBe("ready");
    if (view!.globalSkills.state === "ready") {
      expect(view!.globalSkills.skills[0]?.shadowedByName).toBe("Repo Commit");
    }
    expect(view!.projectSkills.state).toBe("ready");
    expect(view!.persona.self_agreement.revision).toBe("3");
    expect(view!.persona.self_agreement.hasPrevious).toBe(true);
    expect(view!.persona.self_agreement.hasMoreHistory).toBe(true);
    expect(view!.persona.self_agreement.history[0]?.contentLoading).toBe(true);
    expect(view!.persona).not.toHaveProperty("self_habits");
    // No capabilities reported: allow clearing the old preference but invent no choices.
    expect(view!.efforts).toEqual([]);
  });

  it("maps all 5 explicit skill catalog states (loading, stale, empty, unavailable, ready)", () => {
    const botWithModel = decodeBot({
      botId: BOT_MAIN,
      name: "Lin",
      avatar: "sage",
      identityColor: "sage",
      defaultModel: {
        instanceId: INSTANCE_PI_PRIMARY,
        model: "anthropic/claude-sonnet-4-6",
        effort: null,
      },
      lifecycle: "active",
      deletionBarrierAt: null,
      isMain: true,
      version: 1,
      createdAt: ISO,
      updatedAt: ISO,
    });
    const botWithoutModel = decodeBot({ ...botWithModel, defaultModel: null });
    const stateWithModel = makeProjectionState({ bots: [botWithModel] });

    const loadingProvidersView = mapDomainBotToConfigView({
      domainState: stateWithModel,
      botId: BOT_MAIN,
      providers: [],
      projects: sampleProjects,
      activeProjectId: PROJ_APP,
    });
    expect(loadingProvidersView!.globalSkills.state).toBe("loading");
    expect(loadingProvidersView!.projectSkills.state).toBe("loading");

    const unloadedView = mapDomainBotToConfigView({
      domainState: stateWithModel,
      botId: BOT_MAIN,
      providers: [makeProvider({ catalogDigest: "digest-1" })],
      projects: sampleProjects,
      activeProjectId: PROJ_APP,
    });
    expect(unloadedView!.globalSkills.state).toBe("loading");
    expect(unloadedView!.projectSkills.state).toBe("loading");

    const noModelView = mapDomainBotToConfigView({
      domainState: makeProjectionState({ bots: [botWithoutModel] }),
      botId: BOT_MAIN,
      providers: [makeProvider()],
      projects: sampleProjects,
      activeProjectId: null,
    });
    expect(noModelView!.globalSkills).toEqual({
      state: "unavailable",
      reason: "Choose a default model to view skills.",
    });
    expect(noModelView!.projectSkills).toEqual({
      state: "unavailable",
      reason: "No active project selected.",
    });

    const staleView = mapDomainBotToConfigView({
      domainState: stateWithModel,
      botId: BOT_MAIN,
      providers: [
        makeProvider({
          catalogDigest: "digest-2",
          loadedCatalogDigest: "digest-1",
          skills: [
            {
              name: "review",
              displayName: "Code Review",
              path: "/home/.pi/skills/review/SKILL.md",
              scope: "user",
              enabled: false,
            },
          ],
        }),
      ],
      projects: sampleProjects,
      activeProjectId: PROJ_APP,
    });
    expect(staleView!.globalSkills.state).toBe("stale");
    if (staleView!.globalSkills.state === "stale") {
      expect(staleView!.globalSkills.skills[0]?.providerEnabled).toBe(false);
      expect(staleView!.globalSkills.note).toContain("out of date");
    }

    const emptyView = mapDomainBotToConfigView({
      domainState: stateWithModel,
      botId: BOT_MAIN,
      providers: [makeProvider({ skills: [] })],
      projects: sampleProjects,
      activeProjectId: PROJ_APP,
    });
    expect(emptyView!.globalSkills.state).toBe("empty");

    const failedView = mapDomainBotToConfigView({
      domainState: stateWithModel,
      botId: BOT_MAIN,
      providers: [makeProvider({ status: "error", message: "Permission denied on ~/.pi/skills" })],
      projects: sampleProjects,
      activeProjectId: PROJ_APP,
    });
    expect(failedView!.globalSkills).toEqual({
      state: "unavailable",
      reason: "Permission denied on ~/.pi/skills",
    });
  });

  it("maps archiveImpact blockers, coordinator room active members only, and deletionProgress", () => {
    const mainBot = decodeBot({
      botId: BOT_MAIN,
      name: "Lin",
      avatar: "ada",
      identityColor: "sage",
      defaultModel: null,
      lifecycle: "active",
      deletionBarrierAt: null,
      isMain: true,
      version: 1,
      createdAt: ISO,
      updatedAt: ISO,
    });
    const helperBot = decodeBot({ ...mainBot, botId: BOT_HELPER, name: "Kestrel", isMain: false });
    const archivedBot = decodeBot({
      ...mainBot,
      botId: BOT_ARCHIVED,
      name: "OldBot",
      lifecycle: "archived",
      isMain: false,
    });
    const deletingBot = decodeBot({
      ...mainBot,
      botId: BOT_DELETING,
      name: "DeletingBot",
      lifecycle: "deleting",
      deletionBarrierAt: ISO,
      isMain: false,
    });
    const room = decodeRoom({
      roomId: ROOM_ALPHA,
      conversationId: "conv-room-alpha",
      name: "Architecture",
      coordinatorBotId: BOT_MAIN,
      projectId: PROJ_APP,
      nextSeq: 1,
      revision: 5,
      createdAt: ISO,
      updatedAt: ISO,
    });
    const domainState = makeProjectionState({
      bots: [mainBot, helperBot, archivedBot, deletingBot],
      rooms: [room],
      roomMembers: [
        decodeRoomMember({
          roomId: ROOM_ALPHA,
          botId: BOT_MAIN,
          status: "active",
          revision: 1,
          joinedAt: ISO,
          removedAt: null,
          updatedAt: ISO,
        }),
        decodeRoomMember({
          roomId: ROOM_ALPHA,
          botId: BOT_HELPER,
          status: "active",
          revision: 2,
          joinedAt: ISO,
          removedAt: null,
          updatedAt: ISO,
        }),
        decodeRoomMember({
          roomId: ROOM_ALPHA,
          botId: BOT_ARCHIVED,
          status: "active",
          revision: 3,
          joinedAt: ISO,
          removedAt: null,
          updatedAt: ISO,
        }),
      ],
    });
    const archiveImpact = decodeArchiveImpact({
      botId: BOT_MAIN,
      canArchive: false,
      isMain: true,
      isSoleActiveBot: false,
      returnsToOnboarding: false,
      blockers: [
        { kind: "main_bot_successor_required", candidateBotIds: [BOT_HELPER] },
        { kind: "room_coordinator_assigned", roomId: ROOM_ALPHA },
        { kind: "active_work_item", workItemId: "work-1" },
        { kind: "pending_room_delivery", deliveryId: "del-1", roomId: ROOM_ALPHA },
      ],
      activeObservationRuleIds: ["rule-1"],
      exclusiveSubscriptionIds: ["sub-1"],
    });
    const deletionProgress = decodeDeletionProgress({
      job: {
        jobId: "job-1",
        botId: BOT_DELETING,
        barrierAt: ISO,
        status: "failed_retryable",
        lastError: "Temporary I/O failure",
        startedAt: ISO,
        updatedAt: ISO,
        completedAt: null,
        version: 1,
      },
      steps: [
        {
          jobId: "job-1",
          stepKind: "stop_active_runs",
          status: "completed",
          attempts: 1,
          detail: null,
          lastError: null,
          updatedAt: ISO,
          completedAt: ISO,
        },
        {
          jobId: "job-1",
          stepKind: "cleanup_persona",
          status: "failed",
          attempts: 1,
          detail: null,
          lastError: "Locked",
          updatedAt: ISO,
          completedAt: null,
        },
      ],
    });

    const activeView = mapDomainBotToConfigView({
      domainState,
      botId: BOT_MAIN,
      providers: [],
      projects: sampleProjects,
      activeProjectId: null,
      archiveImpact,
      archiveImpactStatus: "ready",
    });
    expect(activeView!.lifecycleBlockers.requiresMainSuccessor).toBe(true);
    expect(activeView!.lifecycleBlockers.candidateSuccessorBots).toEqual([
      { id: BOT_HELPER, name: "Kestrel" },
    ]);
    expect(activeView!.lifecycleBlockers.coordinatorRooms).toEqual([
      {
        roomId: ROOM_ALPHA,
        roomName: "Architecture",
        candidateSuccessorBots: [{ id: BOT_HELPER, name: "Kestrel" }],
      },
    ]);
    expect(activeView!.lifecycleBlockers.activeWorkItemCount).toBe(1);
    expect(activeView!.lifecycleBlockers.pendingRoomDeliveryCount).toBe(1);

    const deletingView = mapDomainBotToConfigView({
      domainState,
      botId: BOT_DELETING,
      providers: [],
      projects: sampleProjects,
      activeProjectId: null,
      deletionProgress,
    });
    expect(deletingView!.lifecycleBlockers.deletionProgress).toMatchObject({
      status: "failed_retryable",
      percentComplete: 50,
      completedSteps: 1,
      totalSteps: 2,
      currentStep: "cleanup_persona",
      isRetryable: true,
      canResume: true,
      lastError: "Temporary I/O failure",
    });
    expect(deletingView!.deletionImpact).toContain("Deletion barrier is active");
  });
});

describe("pure envelope builders", () => {
  const activeMainBot = decodeBot({
    botId: BOT_MAIN,
    name: "Lin",
    avatar: "sage",
    identityColor: "sage",
    defaultModel: {
      instanceId: INSTANCE_PI_PRIMARY,
      model: "anthropic/claude-sonnet-4-6",
      effort: "high",
    },
    lifecycle: "active",
    deletionBarrierAt: null,
    isMain: true,
    version: 7,
    createdAt: ISO,
    updatedAt: ISO,
  });

  it("validates rename & preserves version / trims whitespace", () => {
    expect(buildRenameBotEnvelope({ bot: activeMainBot, name: "   ", requestId: "req-1" })).toEqual(
      {
        ok: false,
        error: "Bot name cannot be empty.",
      },
    );

    expect(
      buildRenameBotEnvelope({ bot: activeMainBot, name: "  Linus  ", requestId: "req-2" }),
    ).toMatchObject({
      ok: true,
      envelope: {
        command: "bot.rename",
        requestId: "req-2",
        expectedVersion: 7,
        payload: { botId: BOT_MAIN, name: "Linus" },
      },
    });
  });

  it("builds avatar, default model selection, restore, and deletion resume envelopes", () => {
    expect(
      buildUpdateAvatarEnvelope({ bot: activeMainBot, avatar: "ember", requestId: "req-av" }),
    ).toMatchObject({
      command: "bot.updateAvatar",
      expectedVersion: 7,
      payload: { botId: BOT_MAIN, avatar: "ember" },
    });

    const selection = resolveDefaultModelSelection({
      bot: activeMainBot,
      providers: [
        makeProvider({ instanceId: INSTANCE_PI_PRIMARY }),
        makeProvider({
          instanceId: INSTANCE_PI_WORK,
          models: [
            {
              slug: "anthropic/claude-sonnet-4-6",
              name: "Claude Sonnet 4.6",
              isCustom: false,
              capabilities: null,
            },
          ],
        }),
      ],
      modelOptionId: `${INSTANCE_PI_WORK}::anthropic/claude-sonnet-4-6`,
    });
    expect(selection).toEqual({
      instanceId: INSTANCE_PI_WORK,
      model: "anthropic/claude-sonnet-4-6",
      effort: null,
    });

    expect(
      buildUpdateDefaultModelEnvelope({
        bot: activeMainBot,
        defaultModel: selection,
        requestId: "req-m",
      }),
    ).toMatchObject({
      command: "bot.updateDefaultModel",
      expectedVersion: 7,
      payload: { botId: BOT_MAIN, defaultModel: selection },
    });

    expect(
      buildRestoreBotEnvelope({
        bot: { botId: BOT_ARCHIVED, version: EntityVersion.make(3) },
        requestId: "req-r",
      }),
    ).toMatchObject({
      command: "bot.restore",
      payload: { botId: BOT_ARCHIVED, expectedVersion: 3 },
    });

    expect(
      buildResumeDeletionCleanupEnvelope({
        botId: BOT_DELETING,
        jobId: "job-1" as never,
        requestId: "req-res",
      }),
    ).toMatchObject({
      command: "bot.resumeDeletionCleanup",
      payload: { botId: BOT_DELETING, jobId: "job-1" },
    });
  });

  it("uses expectedVersion null for first project grant/skill toggle and existing revision thereafter", () => {
    const emptyState = makeProjectionState({ bots: [activeMainBot] });

    expect(
      buildToggleProjectGrantEnvelope({
        domainState: emptyState,
        botId: BOT_MAIN,
        projectId: PROJ_APP,
        access: "read",
        requestId: "req-g1",
      }),
    ).toMatchObject({
      ok: true,
      envelope: {
        command: "bot.project.grant",
        expectedVersion: null,
        payload: { botId: BOT_MAIN, projectId: PROJ_APP },
      },
    });

    expect(
      buildToggleProjectGrantEnvelope({
        domainState: emptyState,
        botId: BOT_MAIN,
        projectId: PROJ_APP,
        access: null,
      }),
    ).toMatchObject({
      ok: true,
      envelope: {
        command: "bot.project.revoke",
        expectedVersion: null,
        payload: { botId: BOT_MAIN, projectId: PROJ_APP },
      },
    });

    const stateWithExisting = makeProjectionState({
      bots: [activeMainBot],
      grants: [
        decodeGrant({
          botId: BOT_MAIN,
          projectId: PROJ_APP,
          status: "active",
          revision: 9,
          createdAt: ISO,
          updatedAt: ISO,
        }),
      ],
      skillConfigs: [
        decodeSkillConfig({
          botId: BOT_MAIN,
          skillId: SKILL_USER_COMMIT,
          enabled: false,
          version: 4,
          updatedAt: ISO,
        }),
      ],
    });

    expect(
      buildToggleProjectGrantEnvelope({
        domainState: stateWithExisting,
        botId: BOT_MAIN,
        projectId: PROJ_APP,
        access: null,
        requestId: "req-g2",
      }),
    ).toMatchObject({
      ok: true,
      envelope: {
        command: "bot.project.revoke",
        expectedVersion: 9,
        payload: { botId: BOT_MAIN, projectId: PROJ_APP },
      },
    });

    expect(
      buildToggleSkillEnvelope({
        domainState: emptyState,
        botId: BOT_MAIN,
        skillId: SKILL_USER_COMMIT,
        enabled: true,
        requestId: "req-s1",
      }),
    ).toMatchObject({
      command: "bot.setSkillEnabled",
      expectedVersion: null,
      payload: { botId: BOT_MAIN, enabled: true },
    });

    expect(
      buildToggleSkillEnvelope({
        domainState: stateWithExisting,
        botId: BOT_MAIN,
        skillId: SKILL_USER_COMMIT,
        enabled: true,
        requestId: "req-s2",
      }),
    ).toMatchObject({
      command: "bot.setSkillEnabled",
      expectedVersion: 4,
      payload: { botId: BOT_MAIN, enabled: true },
    });
  });

  it("parses persona revisions safely and builds revert/reset envelopes", () => {
    expect(parsePersonaRevision("0")).toBeNull();
    expect(parsePersonaRevision("")).toBeNull();
    expect(parsePersonaRevision(null)).toBeNull();
    expect(parsePersonaRevision("5")).toBe(5);

    expect(
      buildRevertPersonaEnvelope({
        botId: BOT_MAIN,
        kind: "self_agreement",
        expectedRevision: "4",
        targetRevision: "2",
        requestId: "req-p1",
      }),
    ).toMatchObject({
      command: "persona.revert",
      payload: {
        selector: { kind: "self_agreement", botId: BOT_MAIN },
        expectedRevision: 4,
        targetRevision: 2,
      },
    });

    expect(
      buildResetPersonaEnvelope({
        botId: BOT_MAIN,
        kind: "self_habits",
        expectedRevision: "0",
        requestId: "req-p2",
      }),
    ).toMatchObject({
      command: "persona.reset",
      payload: { selector: { kind: "self_habits", botId: BOT_MAIN }, expectedRevision: null },
    });
  });

  it("enforces Main Bot & Room Coordinator handover before archive and permanent delete", () => {
    const helperBot = decodeBot({
      ...activeMainBot,
      botId: BOT_HELPER,
      name: "Kestrel",
      isMain: false,
      version: 2,
    });
    const outsiderBot = decodeBot({
      ...activeMainBot,
      botId: BotId.make("bot-outsider"),
      name: "Outsider",
      isMain: false,
      version: 1,
    });
    const room = decodeRoom({
      roomId: ROOM_ALPHA,
      conversationId: "conv-room-alpha",
      name: "Architecture",
      coordinatorBotId: BOT_MAIN,
      projectId: PROJ_APP,
      nextSeq: 2,
      revision: 11,
      createdAt: ISO,
      updatedAt: ISO,
    });
    const domainState = makeProjectionState({
      bots: [activeMainBot, helperBot, outsiderBot],
      rooms: [room],
      roomMembers: [
        decodeRoomMember({
          roomId: ROOM_ALPHA,
          botId: BOT_MAIN,
          status: "active",
          revision: 1,
          joinedAt: ISO,
          removedAt: null,
          updatedAt: ISO,
        }),
        decodeRoomMember({
          roomId: ROOM_ALPHA,
          botId: BOT_HELPER,
          status: "active",
          revision: 2,
          joinedAt: ISO,
          removedAt: null,
          updatedAt: ISO,
        }),
      ],
    });

    expect(buildArchiveWithHandoverEnvelopes({ domainState, botId: BOT_MAIN })).toEqual({
      ok: false,
      error: "Select a successor Main Bot before continuing.",
    });

    expect(
      buildArchiveWithHandoverEnvelopes({
        domainState,
        botId: BOT_MAIN,
        successorMainBotId: BOT_HELPER,
      }),
    ).toEqual({
      ok: false,
      error: "Select a successor coordinator for Architecture.",
    });

    expect(
      buildPermanentDeleteWithHandoverEnvelopes({
        domainState,
        botId: BOT_MAIN,
        successorMainBotId: BOT_HELPER,
        roomCoordinatorSuccessors: { [ROOM_ALPHA]: outsiderBot.botId },
      }),
    ).toEqual({
      ok: false,
      error: "Successor coordinator for Architecture must be an active member Bot.",
    });

    const busyImpact = decodeArchiveImpact({
      botId: BOT_MAIN,
      canArchive: false,
      isMain: true,
      isSoleActiveBot: false,
      returnsToOnboarding: false,
      blockers: [
        { kind: "main_bot_successor_required", candidateBotIds: [BOT_HELPER, outsiderBot.botId] },
        { kind: "room_coordinator_assigned", roomId: ROOM_ALPHA },
        { kind: "active_work_item", workItemId: "work-1" },
      ],
      activeObservationRuleIds: [],
      exclusiveSubscriptionIds: [],
    });
    expect(
      buildArchiveWithHandoverEnvelopes({
        domainState,
        botId: BOT_MAIN,
        archiveImpact: busyImpact,
        successorMainBotId: BOT_HELPER,
        roomCoordinatorSuccessors: { [ROOM_ALPHA]: BOT_HELPER },
      }),
    ).toEqual({
      ok: false,
      error: "Wait for active work items and pending Room deliveries to finish before archiving.",
    });

    let seq = 0;
    const deletePlan = buildPermanentDeleteWithHandoverEnvelopes({
      domainState,
      botId: BOT_MAIN,
      archiveImpact: busyImpact,
      successorMainBotId: BOT_HELPER,
      roomCoordinatorSuccessors: { [ROOM_ALPHA]: BOT_HELPER },
      createRequestId: () => `req-${++seq}`,
    });
    expect(deletePlan).toMatchObject({
      ok: true,
      coordinatorEnvelopes: [
        {
          command: "room.changeCoordinator",
          requestId: "req-1",
          payload: { roomId: ROOM_ALPHA, coordinatorBotId: BOT_HELPER, expectedRevision: 11 },
        },
      ],
      lifecycleEnvelope: {
        command: "bot.permanentDelete",
        requestId: "req-2",
        payload: { botId: BOT_MAIN, expectedVersion: 7, successorMainBotId: BOT_HELPER },
      },
    });

    const soleState = makeProjectionState({ bots: [activeMainBot] });
    const solePlan = buildArchiveWithHandoverEnvelopes({
      domainState: soleState,
      botId: BOT_MAIN,
      createRequestId: () => "req-sole",
    });
    expect(solePlan.ok).toBe(true);
    if (solePlan.ok) {
      expect(solePlan.coordinatorEnvelopes).toEqual([]);
      expect(
        (solePlan.lifecycleEnvelope as { payload?: { successorMainBotId?: unknown } }).payload,
      ).not.toHaveProperty("successorMainBotId");
    }
  });
});

describe("formatting helpers", () => {
  it("formats deletion steps, command receipt errors, and effect causes", () => {
    expect(formatDeletionStepLabel("cleanup_persona")).toBe("Removing Bot records");
    expect(formatDeletionStepLabel(null)).toBe("Preparing deletion cleanup");

    expect(
      formatCommandReceiptError(
        decodeCommandError({ _tag: "version_conflict", expectedVersion: 2, actualVersion: 1 }),
      ),
    ).toBe("Saved state changed elsewhere. Refresh and try again.");
    expect(
      formatCommandReceiptError(
        decodeCommandError({
          _tag: "target_invalidated",
          detail: {
            _tag: "room_coordinator_unavailable",
            botId: BOT_MAIN,
            reason: "coordinator_not_active",
          },
        }),
      ),
    ).toBe("Selected Room coordinator is not active.");
    expect(
      formatCommandReceiptError(
        decodeCommandError({
          _tag: "PersonaDocumentTooLargeError",
          byteLength: 50000,
          maxBytes: 32768,
        }),
      ),
    ).toBe("Persona document exceeds the maximum allowed size.");

    expect(formatBotConfigFailureCause(Cause.fail({ _tag: "PersonaIntegrityError" }))).toBe(
      "Persona document failed integrity verification.",
    );
    expect(formatBotConfigFailureCause(Cause.fail("unexpected"))).toBe(
      "Request failed. Try again.",
    );

    const receiptCheck: Pick<CommandReceipt, "command"> = { command: "bot.rename" };
    expect(receiptCheck.command).toBe("bot.rename");
    expect(Revision.make(1)).toBe(1);
    expect(EnvironmentId.make("env-1")).toBe("env-1");
  });
});

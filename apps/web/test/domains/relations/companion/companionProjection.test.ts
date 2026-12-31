import {
  emptyObservationProjectionState,
  type ObservationProjectionState,
} from "@exodus/client-runtime/observation";
import {
  currentBindingKey,
  emptyDomainProjectionState,
  skillConfigKey,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import { deriveBotSkillId } from "@exodus/contracts/bot";
import type { ServerProvider } from "@exodus/contracts/host";
import {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  EnvironmentId,
  ObservationDeliveryId,
  ObservationRuleId,
  ObservationSubscriptionId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RequestId,
  ThreadId,
  WorkItemId,
  type Bot,
} from "@exodus/contracts/protocol/identity";
import type { EnvironmentProject } from "@exodus/client-runtime/workspace";
import { GTProvider, initializeGT } from "gt-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

const mockedCompanionState = vi.hoisted(() => ({
  environmentId: null as EnvironmentId | null,
  projects: [] as ReadonlyArray<
    Pick<EnvironmentProject, "id" | "environmentId" | "title" | "workspaceRoot" | "isScratch">
  >,
  domainState: undefined as DomainProjectionState | undefined,
  observationState: undefined as ObservationProjectionState | undefined,
  providersByEnv: new Map<EnvironmentId, ReadonlyArray<ServerProvider>>(),
}));

vi.mock("~/environments/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/environments/environments")>()),
  usePrimaryEnvironmentId: () => mockedCompanionState.environmentId,
  useEnvironmentProviders: () => mockedCompanionState.providersByEnv,
}));

vi.mock("~/environments/entities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/environments/entities")>()),
  useProjects: () => mockedCompanionState.projects,
}));

vi.mock("~/environments/exodus", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/environments/exodus")>();
  return {
    ...actual,
    useExodusDomainProjection: () => ({
      status: "ready" as const,
      state: mockedCompanionState.domainState ?? emptyDomainProjectionState,
      error: null,
    }),
    useExodusObservationProjection: () => ({
      status: "ready" as const,
      state: mockedCompanionState.observationState ?? emptyObservationProjectionState,
      error: null,
    }),
    useExodusDispatchCommand: () => vi.fn(),
  };
});

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { BotCompanionView } from "~/domains/relations/companion/BotCompanionView";
import {
  insertAutomationSetupDraft,
  mapBotAutomationsForCompanion,
  mapDomainProjectionToCompanionBot,
} from "~/domains/relations/companion/companionProjection";

const NOW = "2026-11-30T10:15:00.000Z";
const FIVE_MIN_AGO = "2026-11-30T10:10:00.000Z";
const PROVIDER_ID = ProviderInstanceId.make("pi-default");

const SKILL_QA_PATH = "/skills/visual-qa/SKILL.md";
const SKILL_GIT_PATH = "/skills/git-craft/SKILL.md";
const SKILL_QA_ID = deriveBotSkillId({ scope: "pi_global", projectId: null, path: SKILL_QA_PATH });
const SKILL_GIT_ID = deriveBotSkillId({
  scope: "pi_global",
  projectId: null,
  path: SKILL_GIT_PATH,
});

const sampleSkills = [
  {
    name: "visual-qa",
    displayName: "Visual QA",
    shortDescription: "Screenshot audit",
    path: SKILL_QA_PATH,
    scope: "user" as const,
    enabled: true,
  },
  {
    name: "git-craft",
    displayName: "Git craft",
    path: SKILL_GIT_PATH,
    scope: "user" as const,
    enabled: true,
  },
];

const sampleProviders: ReadonlyArray<ServerProvider> = [
  {
    instanceId: PROVIDER_ID,
    driver: ProviderDriverKind.make("pi"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: NOW,
    models: [
      {
        slug: "anthropic/claude-sonnet-4",
        name: "Claude Sonnet 4",
        shortName: "Claude Sonnet",
        isCustom: false,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: sampleSkills,
    workspaceSnapshots: [
      {
        cwd: "/workspace/exodus",
        checkedAt: NOW,
        skills: sampleSkills,
        slashCommands: [],
      },
    ],
  },
];

function makeRule(input: {
  id: ObservationRuleId;
  subId: ObservationSubscriptionId;
  botId: BotId | null;
  subject: string;
  createdAt: string;
  executorKind?: "bot_worker" | "deterministic_workflow";
  workflowName?: string | null;
  creatorKind?: "user" | "bot";
  status?: "active" | "awaiting_approval";
  version?: number;
  approvalReqId?: RequestId;
}): ObservationProjectionState["rules"][string] {
  const executorKind = input.executorKind ?? "bot_worker";
  const action = {
    schemaVersion: 1 as const,
    executorKind,
    subject: input.subject,
    params: {},
    toolIds: [],
    audience: { kind: "user_private" as const, id: "user" },
  };
  return {
    ruleId: input.id,
    subscriptionId: input.subId,
    executorKind,
    responsibleBotId: input.botId,
    targetProjectId: null,
    workflowName: input.workflowName ?? null,
    creatorKind: input.creatorKind ?? "user",
    grantId: null,
    grantRevision: null,
    action,
    pendingProposal: input.approvalReqId
      ? {
          schemaVersion: 1,
          proposalDigest: "sha256:abc",
          expectedRuleVersion: EntityVersion.make(1),
          expectedGrantRevision: null,
          requestId: input.approvalReqId,
          proposedAction: action,
        }
      : null,
    resumeAfterSequence: null,
    coalesceWindowMs: 0,
    offlineCatchupEnabled: false,
    maxWakesPerWindow: 5,
    quotaWindowMs: 60_000,
    status: input.status ?? "active",
    version: EntityVersion.make(input.version ?? 1),
    createdAt: input.createdAt,
    updatedAt: NOW,
  };
}

function makeBot(id: string, name: string, avatar: string | null, isMain = false): Bot {
  return {
    botId: BotId.make(id),
    name,
    avatar,
    identityColor: "ember",
    defaultModel: { instanceId: PROVIDER_ID, model: "anthropic/claude-sonnet-4", effort: "high" },
    lifecycle: "active",
    deletionBarrierAt: null,
    isMain,
    version: EntityVersion.make(1),
    createdAt: FIVE_MIN_AGO,
    updatedAt: NOW,
  };
}

describe("companionProjection", () => {
  it("only offers model repair after provider availability is known", () => {
    const botId = BotId.make("mira");
    const domainState = {
      ...emptyDomainProjectionState,
      bots: { [botId]: makeBot(botId, "Mira", "mira") },
    };
    expect(mapDomainProjectionToCompanionBot({ domainState, botId })).toMatchObject({
      statusSubtitle: "Loading…",
    });
    expect(mapDomainProjectionToCompanionBot({ domainState, botId })?.modelIssue).toBeUndefined();
    expect(mapDomainProjectionToCompanionBot({ domainState, botId, providers: [] })).toMatchObject({
      modelIssue: true,
    });
  });

  it("maps Bot identity, model readiness, bound project, active Workers with responsible Bot portrait, and available skills", () => {
    const miraId = BotId.make("bot-mira");
    const renId = BotId.make("bot-ren");
    const mainConvId = ConversationId.make("conv-mira-main");
    const bindingId = BindingId.make("bind-mira-main");
    const projectId = ProjectId.make("proj-exodus");
    const workRunningId = WorkItemId.make("work-running");
    const workCompletedId = WorkItemId.make("work-completed");

    const domainState: DomainProjectionState = {
      ...emptyDomainProjectionState,
      bots: {
        [miraId]: makeBot(miraId, "Mira", "mira", true),
        [renId]: makeBot(renId, "Ren", "ren", false),
      },
      conversations: {
        [mainConvId]: {
          conversationId: mainConvId,
          kind: "main",
          botId: miraId,
          version: EntityVersion.make(1),
          createdAt: FIVE_MIN_AGO,
          updatedAt: NOW,
        },
      },
      bindings: {
        [bindingId]: {
          bindingId,
          conversationId: mainConvId,
          botId: miraId,
          kind: "bot_main",
          generation: 1,
          projectId,
          threadId: ThreadId.make("thread-mira"),
          status: "valid",
          invalidationReason: null,
          version: EntityVersion.make(1),
          createdAt: FIVE_MIN_AGO,
          updatedAt: NOW,
        },
      },
      currentBindings: {
        [currentBindingKey({ kind: "conversation", conversationId: mainConvId })]: {
          scope: { kind: "conversation", conversationId: mainConvId },
          bindingId,
          version: EntityVersion.make(1),
          updatedAt: NOW,
        },
      },
      skillConfigs: {
        [skillConfigKey(miraId, SKILL_GIT_ID)]: {
          botId: miraId,
          skillId: SKILL_GIT_ID,
          enabled: false,
          version: EntityVersion.make(1),
          updatedAt: NOW,
        },
      },
      workItems: {
        [workRunningId]: {
          workItemId: workRunningId,
          title: "Check layout spacing",
          goal: "Check layout spacing",
          completionCondition: "Report ready",
          origin: {
            conversationId: mainConvId,
            bindingId,
            messageId: null,
            initiator: { kind: "bot", botId: miraId },
            audience: { kind: "user_private" },
          },
          responsibleBotId: renId,
          projectId,
          currentAttemptId: null,
          result: null,
          artifacts: [],
          status: "running",
          version: EntityVersion.make(1),
          createdAt: FIVE_MIN_AGO,
          updatedAt: NOW,
        },
        [workCompletedId]: {
          workItemId: workCompletedId,
          title: "Finished task",
          goal: "Finished task",
          completionCondition: "Done",
          origin: {
            conversationId: mainConvId,
            bindingId,
            messageId: null,
            initiator: { kind: "bot", botId: miraId },
            audience: { kind: "user_private" },
          },
          responsibleBotId: miraId,
          projectId,
          currentAttemptId: null,
          result: null,
          artifacts: [],
          status: "completed",
          version: EntityVersion.make(2),
          createdAt: FIVE_MIN_AGO,
          updatedAt: NOW,
        },
      },
    };

    const model = mapDomainProjectionToCompanionBot({
      domainState,
      botId: miraId,
      providers: sampleProviders,
      projects: [{ id: projectId, title: "Exodus", workspaceRoot: "/workspace/exodus" }],
      personaSummary: { summary: "Direct collaborator" },
      contextUsage: { usedTokens: null, limitTokens: 200_000 },
      nowMs: Date.parse(NOW),
    });

    expect(model).not.toBeNull();
    expect(model!.id).toBe(miraId);
    expect(model!.displayName).toBe("Mira");
    expect(model!.portraitSrc).toBeTruthy();
    expect(model!.modelIssue).toBeUndefined();
    expect(model!.project).toEqual({
      id: projectId,
      name: "Exodus",
      pathHint: "/workspace/exodus",
    });
    expect(model!.contextUsage).toEqual({ usedTokens: null, limitTokens: 200_000 });
    expect(model!.persona).toEqual({ summary: "Direct collaborator" });

    expect(model!.runningWorkers).toHaveLength(1);
    expect(model!.runningWorkers[0]).toMatchObject({
      id: workRunningId,
      title: "Check layout spacing",
      elapsedLabel: "5m",
      state: "running",
      responsibleBotName: "Ren",
    });
    expect(model!.runningWorkers[0]?.responsibleBotPortraitSrc).toBeTruthy();
    expect(model!.recentWork).toBeUndefined(); // Completed history is supplied by the exact query, not the global map.

    expect(model!.skills).toEqual([
      expect.objectContaining({
        id: SKILL_QA_ID,
        name: "Visual QA",
        summary: "Screenshot audit",
        enabled: true,
      }),
      expect.objectContaining({ id: SKILL_GIT_ID, name: "Git craft", enabled: false }),
    ]);
  });

  it("filters automation rules strictly by responsibleBotId and maps lifecycle, schedule, approval, and last run status", () => {
    const miraId = BotId.make("bot-mira");
    const renId = BotId.make("bot-ren");
    const subId = ObservationSubscriptionId.make("sub-daily");
    const ruleMiraActive = ObservationRuleId.make("rule-mira-active");
    const ruleMiraApproval = ObservationRuleId.make("rule-mira-approval");
    const ruleRen = ObservationRuleId.make("rule-ren");
    const ruleBotless = ObservationRuleId.make("rule-botless");
    const approvalReqId = RequestId.make("req-approval-1");

    const domainState: DomainProjectionState = {
      ...emptyDomainProjectionState,
      bots: {
        [miraId]: makeBot(miraId, "Mira", "mira", true),
        [renId]: makeBot(renId, "Ren", "ren", false),
      },
    };

    const observationState: ObservationProjectionState = {
      ...emptyObservationProjectionState,
      subscriptions: {
        [subId]: {
          subscriptionId: subId,
          sourceKind: "builtin.schedule",
          targetKey: "daily-digest",
          credentialScopeKey: "builtin",
          filterDigest: "digest",
          ownerKind: "user_private",
          ownerId: "user",
          projectId: null,
          exclusiveBotId: null,
          schedule: { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] },
          nextDueAt: NOW,
          status: "active",
          version: EntityVersion.make(1),
          createdAt: FIVE_MIN_AGO,
          updatedAt: NOW,
        },
      },
      rules: {
        [ruleMiraActive]: makeRule({
          id: ruleMiraActive,
          subId,
          botId: miraId,
          subject: "Morning research brief",
          createdAt: "2026-11-30T08:00:00.000Z",
          version: 3,
        }),
        [ruleMiraApproval]: makeRule({
          id: ruleMiraApproval,
          subId,
          botId: miraId,
          subject: "Nightly PR triage",
          createdAt: "2026-11-30T09:00:00.000Z",
          creatorKind: "bot",
          status: "awaiting_approval",
          approvalReqId,
        }),
        [ruleRen]: makeRule({
          id: ruleRen,
          subId,
          botId: renId,
          subject: "Ren only rule",
          createdAt: "2026-11-30T09:30:00.000Z",
        }),
        [ruleBotless]: makeRule({
          id: ruleBotless,
          subId,
          botId: null,
          subject: "Deterministic cleanup",
          createdAt: "2026-11-30T09:45:00.000Z",
          executorKind: "deterministic_workflow",
          workflowName: "ci-cleanup",
        }),
      },
      deliveries: {
        "deliv-1": {
          deliveryId: ObservationDeliveryId.make("deliv-1"),
          subscriptionId: subId,
          ruleId: ruleMiraActive,
          ruleVersion: EntityVersion.make(3),
          channel: "worker_execution",
          grantId: null,
          grantRevision: null,
          coalesceKey: "k1",
          eventIds: [],
          sourceRefs: [],
          sealedAction: null,
          timingGeneration: null,
          dueMonoMs: null,
          claimGeneration: null,
          claimedMonoMs: null,
          status: "admitted",
          executionRef: null,
          reason: null,
          createdAt: FIVE_MIN_AGO,
          updatedAt: NOW,
        },
      },
    };

    const items = mapBotAutomationsForCompanion({
      domainState,
      observationState,
      botId: miraId,
    });

    expect(items.map((item) => item.id)).toEqual([ruleMiraActive, ruleMiraApproval]);
    expect(items[0]).toMatchObject({
      id: ruleMiraActive,
      subscriptionId: subId,
      version: EntityVersion.make(3),
      title: "Morning research brief",
      responsibleBotId: miraId,
      responsibleBotName: "Mira",
      scheduleSummary: "Weekdays 09:00",
      enabled: true,
      lifecycleState: "active",
      lastRunStatus: "succeeded",
      pendingApprovalId: null,
    });
    expect(items[1]).toMatchObject({
      id: ruleMiraApproval,
      title: "Nightly PR triage",
      enabled: false,
      lifecycleState: "awaiting_approval",
      lastRunStatus: "never",
      pendingApprovalId: approvalReqId,
    });
  });

  it("writes the automation setup prompt strictly into the Main conversation draft without sending", () => {
    const miraId = BotId.make("bot-mira");
    const mainConvId = ConversationId.make("conv-mira-main");
    const store = createInteractionTargetStore({ storage: null });
    const domainState: DomainProjectionState = {
      ...emptyDomainProjectionState,
      bots: { [miraId]: makeBot(miraId, "Mira", "mira", true) },
      conversations: {
        [mainConvId]: {
          conversationId: mainConvId,
          kind: "main",
          botId: miraId,
          version: EntityVersion.make(1),
          createdAt: FIVE_MIN_AGO,
          updatedAt: NOW,
        },
      },
    };

    const firstTarget = insertAutomationSetupDraft({
      store,
      domainState,
      botId: miraId,
      draftText: "Help me set up an automation for Mira: ",
    });

    expect(firstTarget).toBe(mainConvId);
    expect(store.getActiveTarget()).toEqual({ conversationId: mainConvId });
    expect(store.getDraft(mainConvId)?.text).toBe("Help me set up an automation for Mira: ");

    // Existing draft text is preserved rather than overwritten.
    insertAutomationSetupDraft({
      store,
      domainState,
      botId: miraId,
      draftText: "Check PR comments every morning",
    });
    expect(store.getDraft(mainConvId)?.text).toBe(
      "Help me set up an automation for Mira: \nCheck PR comments every morning",
    );
  });

  it("masks internal scratch projects from Companion bound project, worker copy labels, and project skill lookup", () => {
    const miraId = BotId.make("bot-mira");
    const mainConvId = ConversationId.make("conv-mira-main");
    const bindingId = BindingId.make("bind-mira-scratch");
    const scratchProjectId = ProjectId.make("proj-internal-scratch");
    const workId = WorkItemId.make("work-scratch");

    const domainState: DomainProjectionState = {
      ...emptyDomainProjectionState,
      bots: { [miraId]: makeBot(miraId, "Mira", "mira", true) },
      conversations: {
        [mainConvId]: {
          conversationId: mainConvId,
          kind: "main",
          botId: miraId,
          version: EntityVersion.make(1),
          createdAt: FIVE_MIN_AGO,
          updatedAt: NOW,
        },
      },
      bindings: {
        [bindingId]: {
          bindingId,
          conversationId: mainConvId,
          botId: miraId,
          kind: "bot_main",
          generation: 1,
          projectId: scratchProjectId,
          threadId: ThreadId.make("thread-mira"),
          status: "valid",
          invalidationReason: null,
          version: EntityVersion.make(1),
          createdAt: FIVE_MIN_AGO,
          updatedAt: NOW,
        },
      },
      currentBindings: {
        [currentBindingKey({ kind: "conversation", conversationId: mainConvId })]: {
          scope: { kind: "conversation", conversationId: mainConvId },
          bindingId,
          version: EntityVersion.make(1),
          updatedAt: NOW,
        },
      },
      workItems: {
        [workId]: {
          workItemId: workId,
          title: "Summarize notes",
          goal: "Summarize notes",
          completionCondition: "Done",
          origin: {
            conversationId: mainConvId,
            bindingId,
            messageId: null,
            initiator: { kind: "bot", botId: miraId },
            audience: { kind: "user_private" },
          },
          responsibleBotId: miraId,
          projectId: scratchProjectId,
          currentAttemptId: null,
          result: null,
          artifacts: [],
          status: "running",
          version: EntityVersion.make(1),
          createdAt: FIVE_MIN_AGO,
          updatedAt: NOW,
        },
      },
    };

    const fromScratchEntry = mapDomainProjectionToCompanionBot({
      domainState,
      botId: miraId,
      providers: sampleProviders,
      projects: [
        {
          id: scratchProjectId,
          title: "Internal Scratch",
          workspaceRoot: "/tmp/scratch",
          isScratch: true,
        },
      ],
      nowMs: Date.parse(NOW),
    });
    expect(fromScratchEntry?.project).toBeNull();
    expect(fromScratchEntry?.runningWorkers[0]?.workCopyLabel).toBeUndefined();

    const fromPredicate = mapDomainProjectionToCompanionBot({
      domainState,
      botId: miraId,
      providers: sampleProviders,
      projects: [],
      isInternalScratchProject: (id) => id === scratchProjectId,
      nowMs: Date.parse(NOW),
    });
    expect(fromPredicate?.project).toBeNull();
    expect(fromPredicate?.runningWorkers[0]?.workCopyLabel).toBeUndefined();

    const envId = EnvironmentId.make("env-local");
    const otherEnvId = EnvironmentId.make("env-remote");
    mockedCompanionState.environmentId = envId;
    mockedCompanionState.domainState = domainState;
    mockedCompanionState.observationState = emptyObservationProjectionState;
    mockedCompanionState.providersByEnv = new Map([[envId, sampleProviders]]);
    mockedCompanionState.projects = [
      {
        id: scratchProjectId,
        environmentId: envId,
        title: "Internal Scratch",
        workspaceRoot: "/tmp/scratch",
        isScratch: true,
      },
      {
        id: scratchProjectId,
        environmentId: otherEnvId,
        title: "Foreign Project",
        workspaceRoot: "/tmp/foreign",
      },
    ];
    const html = renderToStaticMarkup(
      createElement(
        GTProvider,
        { locale: "en", translations: { en: {} } },
        createElement(BotCompanionView, {
          botId: miraId,
          environmentId: envId,
          onBindProject: () => {},
        }),
      ),
    );
    expect(html).not.toContain("Bind project");
    expect(html).toContain('data-slot="companion-project-row"');
    expect(html).toContain("Project access");
    expect(html).not.toContain('data-slot="companion-overflow-trigger"');
    expect(html).not.toContain("Internal Scratch");
    expect(html).not.toContain("Foreign Project");
    expect(html).not.toContain(scratchProjectId);
  });
});

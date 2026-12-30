import {
  emptyObservationProjectionState,
  type ObservationProjectionState,
} from "@exodus/client-runtime/observation";
import {
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import type { AutomationGrant, SourceDisclosureGrant } from "@exodus/contracts/automation";
import type {
  ObservationCursor,
  ObservationDelivery,
  ObservationInstant,
  ObservationRule,
  ObservationSubscription,
} from "@exodus/contracts/observation";
import type { CommandError, CommandReceipt } from "@exodus/contracts/protocol/command";
import {
  AutomationGrantId,
  BotId,
  ConversationId,
  EntityVersion,
  NonNegativeInt,
  ObservationRuleId,
  ObservationSubscriptionId,
  PositiveInt,
  ProjectId,
  RequestId,
  Revision,
  type Bot,
  type ObservationDeliveryId,
  type SourceDisclosureId,
} from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "vite-plus/test";
import { resolveContinuousGrantState } from "~/domains/work/automation/connected/automationDisplayHelpers";
import { buildWorkflowGrantPlan } from "~/domains/work/automation/connected/grantAndSubscriptionCommands";

import {
  buildApproveAutomationProposalPlan,
  buildApproveContinuousGrantPlan,
  buildCreateAutomationRulePlan,
  buildCreateObservationSubscriptionPlan,
  buildDefaultAutomationGrantCeiling,
  buildDeleteAutomationRulePlan,
  buildDeleteObservationSubscriptionPlan,
  buildGrantUserPrivateDisclosurePlan,
  buildRejectAutomationProposalPlan,
  buildRevokeContinuousGrantPlan,
  buildRevokeUserPrivateDisclosurePlan,
  buildToggleAutomationRulePlan,
  buildToggleObservationSubscriptionPlan,
  buildUpdateAutomationRulePlan,
  buildUpdateObservationSubscriptionPlan,
  buildUpdateReportTargetPlan,
  classifyAutomationCommandResult,
  selectAutomationsByResponsibleBot,
  selectGlobalAutomationsGroupedByBot,
  validateAutomationRuleInput,
} from "~/domains/work/automation/connected/automationProjection";

const FIXED_ISO = "2026-11-30T10:00:00.000Z" as ObservationInstant;
const FIXED_NOW_MS = Date.parse(FIXED_ISO);
const BOT_ALPHA = BotId.make("bot-alpha");
const BOT_BETA = BotId.make("bot-beta");
const BOT_ARCHIVED = BotId.make("bot-archived");
const CONV_ALPHA_MAIN = ConversationId.make("conv-alpha-main");
const CONV_MISSING = ConversationId.make("conv-deleted");
const PROJ_ONE = ProjectId.make("proj-one");
const SUB_BOT_ALPHA = ObservationSubscriptionId.make("sub-bot-alpha");
const SUB_USER_PRIVATE = ObservationSubscriptionId.make("sub-user-private");
const SUB_STANDALONE = ObservationSubscriptionId.make("sub-standalone");
const GRANT_ALPHA = AutomationGrantId.make("grant-alpha");
const DISC_PRIVATE = "disc-private" as SourceDisclosureId;

function makeBot(
  botId: BotId,
  name: string,
  avatar: string | null,
  lifecycle: "active" | "archived",
  isMain = false,
): Bot {
  const base = {
    botId,
    name,
    avatar,
    identityColor: "ember",
    defaultModel: null,
    deletionBarrierAt: null,
    version: EntityVersion.make(1),
    createdAt: FIXED_ISO,
    updatedAt: FIXED_ISO,
  };
  return lifecycle === "archived"
    ? { ...base, lifecycle: "archived", isMain: false }
    : { ...base, lifecycle: "active", isMain };
}

function makeDomainState(): DomainProjectionState {
  return {
    ...emptyDomainProjectionState,
    bots: {
      [BOT_ALPHA]: makeBot(BOT_ALPHA, "Alpha", "ember", "active", true),
      [BOT_BETA]: makeBot(BOT_BETA, "Beta", "grove", "active"),
      [BOT_ARCHIVED]: makeBot(BOT_ARCHIVED, "Legacy Bot", null, "archived"),
    },
    conversations: {
      [CONV_ALPHA_MAIN]: {
        conversationId: CONV_ALPHA_MAIN,
        kind: "main",
        botId: BOT_ALPHA,
        version: EntityVersion.make(1),
        createdAt: FIXED_ISO,
        updatedAt: FIXED_ISO,
      },
    },
  };
}

function makeSubscription(
  overrides: Partial<ObservationSubscription> & {
    readonly subscriptionId: ObservationSubscriptionId;
  },
): ObservationSubscription {
  return {
    sourceKind: "builtin.schedule",
    targetKey: "daily-standup",
    credentialScopeKey: "default",
    filterDigest: "default",
    ownerKind: "project",
    ownerId: PROJ_ONE,
    projectId: PROJ_ONE,
    exclusiveBotId: null,
    schedule: { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] },
    nextDueAt: null,
    status: "active",
    version: EntityVersion.make(1),
    createdAt: FIXED_ISO,
    updatedAt: FIXED_ISO,
    ...overrides,
  };
}

function makeRule(
  overrides: Partial<ObservationRule> & { readonly ruleId: ObservationRuleId },
): ObservationRule {
  return {
    subscriptionId: SUB_BOT_ALPHA,
    executorKind: "bot_worker",
    responsibleBotId: BOT_ALPHA,
    targetProjectId: PROJ_ONE,
    workflowName: null,
    creatorKind: "user",
    grantId: GRANT_ALPHA,
    grantRevision: Revision.make(1),
    status: "active",
    action: {
      schemaVersion: 1,
      executorKind: "bot_worker",
      subject: "PR triage",
      params: {},
      toolIds: [],
      audience: { kind: "project", projectId: PROJ_ONE },
      reportTargetConversationId: CONV_ALPHA_MAIN,
    },
    reportTargetConversationId: CONV_ALPHA_MAIN,
    pendingProposal: null,
    resumeAfterSequence: null,
    coalesceWindowMs: NonNegativeInt.make(0),
    offlineCatchupEnabled: false,
    maxWakesPerWindow: PositiveInt.make(10),
    quotaWindowMs: PositiveInt.make(60_000),
    version: EntityVersion.make(2),
    createdAt: FIXED_ISO,
    updatedAt: FIXED_ISO,
    ...overrides,
  };
}

function makeProposal(ruleId: ObservationRuleId): ObservationRule["pendingProposal"] {
  return {
    schemaVersion: 1,
    proposalDigest: `digest-${ruleId}`,
    expectedRuleVersion: EntityVersion.make(2),
    expectedGrantRevision: Revision.make(1),
    requestId: RequestId.make("prop-1"),
    proposedAction: {
      schemaVersion: 1,
      executorKind: "bot_worker",
      eventHandling: "latest",
      subject: "PR triage",
      params: {},
      toolIds: [],
      audience: { kind: "project", projectId: PROJ_ONE },
    },
  };
}

function makeGrant(domainState: DomainProjectionState): AutomationGrant {
  return {
    grantId: GRANT_ALPHA,
    botId: BOT_ALPHA,
    projectId: PROJ_ONE,
    revision: Revision.make(1),
    ceiling: buildDefaultAutomationGrantCeiling({
      domainState,
      botId: BOT_ALPHA,
      projectId: PROJ_ONE,
    }),
    commandRequestId: RequestId.make("req-grant"),
    createdAt: FIXED_ISO,
    revokedAt: null,
    updatedAt: FIXED_ISO,
  };
}

function makeDisclosure(ruleId: ObservationRuleId | null): SourceDisclosureGrant {
  return {
    disclosureId: DISC_PRIVATE,
    targetBotId: BOT_ALPHA,
    subscriptionId: SUB_USER_PRIVATE,
    ruleId,
    sourceId: null,
    sourceRevision: null,
    expiresAt: null,
    revokedAt: null,
    revision: Revision.make(1),
    commandRequestId: RequestId.make("req-disc"),
    createdAt: FIXED_ISO,
    updatedAt: FIXED_ISO,
  };
}

describe("automationProjection selectors and command authorities", () => {
  it.each(["active", "paused"] as const)(
    "keeps %s execution separate from a proposed matter change and invalidates old proposals",
    (status) => {
      const domain = makeDomainState();
      const ruleId = ObservationRuleId.make("reassign");
      const original = makeRule({ ruleId, status });
      const action = { ...original.action, eventHandling: "each" as const, matterId: "before" };
      const rule = {
        ...original,
        action,
        pendingProposal: {
          ...makeProposal(ruleId)!,
          proposedAction: { ...action, matterId: "after" },
        },
      };
      const state = {
        ...emptyObservationProjectionState,
        automationGrants: { [GRANT_ALPHA]: makeGrant(domain) },
      };
      const project = (current: ObservationRule) =>
        selectAutomationsByResponsibleBot(
          domain,
          { ...state, rules: { [ruleId]: current } },
          BOT_ALPHA,
        );
      const group = project(rule);
      expect(group.pendingApprovalCount).toBe(1);
      expect(group.rules[0]?.summary).toMatchObject({
        enabled: status === "active",
        lifecycleState: status,
        pendingApprovalId: "prop-1",
        matterId: "before",
        proposedMatterId: "after",
      });
      expect(group.rules[0]?.summary.proposedEventHandlingLabel).toBeUndefined();
      const stale = { ...rule, version: EntityVersion.make(3) };
      const updated = project(stale);
      expect(updated.pendingApprovalCount).toBe(0);
      expect(updated.rules[0]?.summary.pendingApprovalId).toBeNull();
      expect(updated.rules[0]?.summary.proposedMatterId).toBeUndefined();
      expect(buildApproveAutomationProposalPlan(state, stale, GRANT_ALPHA, "confirm").kind).toBe(
        "invalid",
      );
      expect(buildRejectAutomationProposalPlan(stale, "reject").kind).toBe("invalid");
    },
  );

  it("stops offering a listener grant after its target or filter changes", () => {
    const rule = makeRule({ ruleId: ObservationRuleId.make("listener-rule") });
    const listener = makeSubscription({ subscriptionId: SUB_BOT_ALPHA });
    const grant = makeGrant(makeDomainState());
    const state = {
      ...emptyObservationProjectionState,
      rules: { [rule.ruleId]: rule },
      automationGrants: {
        [GRANT_ALPHA]: {
          ...grant,
          ceiling: {
            ...grant.ceiling,
            sourceSelectors: [
              {
                ownerKind: "project" as const,
                projectId: PROJ_ONE,
                subscription: {
                  ruleId: rule.ruleId,
                  subscriptionId: listener.subscriptionId,
                  targetKey: listener.targetKey,
                  filterDigest: listener.filterDigest,
                },
              },
            ],
          },
        },
      },
    };
    const resolve = (subscription: ObservationSubscription) =>
      resolveContinuousGrantState(
        { ...state, subscriptions: { [SUB_BOT_ALPHA]: subscription } },
        rule,
      );
    expect(resolve(listener).status).toBe("granted");
    for (const change of [{ targetKey: "other" }, { filterDigest: "other" }]) {
      expect(resolve({ ...listener, ...change })).toMatchObject({
        status: "missing",
        matchingActiveGrants: [],
      });
    }
  });

  it("groups rules and subscriptions strictly by responsibleBotId and separates No responsible Bot", () => {
    const domainState = makeDomainState();
    const standaloneCursor: ObservationCursor = {
      subscriptionId: SUB_STANDALONE,
      cursorValue: "cur-9",
      coverageMode: "history_gap",
      coveredFromAt: null,
      coveredThroughAt: FIXED_ISO,
      gapReason: "retention_pruned",
      lastSyncAt: FIXED_ISO,
      version: EntityVersion.make(9),
    };
    const observationState: ObservationProjectionState = {
      ...emptyObservationProjectionState,
      subscriptions: {
        [SUB_BOT_ALPHA]: makeSubscription({
          subscriptionId: SUB_BOT_ALPHA,
          ownerKind: "bot_private",
          ownerId: BOT_ALPHA,
          projectId: null,
          exclusiveBotId: BOT_ALPHA,
          targetKey: "alpha-inbox",
        }),
        [SUB_USER_PRIVATE]: makeSubscription({
          subscriptionId: SUB_USER_PRIVATE,
          sourceKind: "builtin.webhook",
          ownerKind: "user_private",
          ownerId: "user",
          projectId: null,
          schedule: null,
          targetKey: "personal-calendar",
        }),
        [SUB_STANDALONE]: makeSubscription({
          subscriptionId: SUB_STANDALONE,
          sourceKind: "builtin.pull-request",
          ownerKind: "project",
          ownerId: PROJ_ONE,
          projectId: PROJ_ONE,
          schedule: null,
          targetKey: "repo:exodus/web",
        }),
      },
      cursors: { [SUB_STANDALONE]: standaloneCursor },
      rules: {
        "rule-active": makeRule({
          ruleId: ObservationRuleId.make("rule-active"),
          status: "active",
          subscriptionId: SUB_USER_PRIVATE,
          targetProjectId: null,
        }),
        "rule-paused": makeRule({
          ruleId: ObservationRuleId.make("rule-paused"),
          status: "paused",
          responsibleBotId: BOT_BETA,
          grantId: null,
          grantRevision: null,
        }),
        "rule-awaiting": makeRule({
          ruleId: ObservationRuleId.make("rule-awaiting"),
          status: "awaiting_approval",
          grantId: null,
          grantRevision: null,
          pendingProposal: makeProposal(ObservationRuleId.make("rule-awaiting")),
        }),
        "rule-revoked": makeRule({
          ruleId: ObservationRuleId.make("rule-revoked"),
          status: "revoked",
        }),
        "rule-unbound": makeRule({
          ruleId: ObservationRuleId.make("rule-unbound"),
          status: "unbound",
          reportTargetConversationId: CONV_MISSING,
          action: {
            schemaVersion: 1,
            executorKind: "bot_worker",
            subject: "Unbound cleanup",
            params: {},
            toolIds: [],
            audience: { kind: "bot_private", botId: BOT_ALPHA },
          },
        }),
        "rule-deterministic": makeRule({
          ruleId: ObservationRuleId.make("rule-deterministic"),
          subscriptionId: SUB_STANDALONE,
          executorKind: "deterministic_workflow",
          responsibleBotId: null,
          workflowName: "nightly-sync",
          grantId: null,
          grantRevision: null,
          status: "active",
          action: {
            schemaVersion: 1,
            executorKind: "deterministic_workflow",
            subject: "Deterministic repo sync",
            params: {},
            toolIds: [],
            audience: { kind: "project", projectId: PROJ_ONE },
            workflowVersion: PositiveInt.make(1),
            reportTargetConversationId: CONV_ALPHA_MAIN,
          },
        }),
      },
      automationGrants: { [GRANT_ALPHA]: makeGrant(domainState) },
      disclosureGrants: { [DISC_PRIVATE]: makeDisclosure(null) },
      deliveries: {
        "deliv-1": {
          deliveryId: "deliv-1" as ObservationDeliveryId,
          subscriptionId: SUB_USER_PRIVATE,
          ruleId: ObservationRuleId.make("rule-active"),
          status: "delivered",
          createdAt: FIXED_ISO,
          updatedAt: FIXED_ISO,
        } as unknown as ObservationDelivery,
      },
      deliverySequences: { ["deliv-1" as ObservationDeliveryId]: 1 },
    };

    const alphaGroup = selectAutomationsByResponsibleBot(domainState, observationState, BOT_ALPHA, {
      nowMs: FIXED_NOW_MS,
    });
    expect(alphaGroup.rules.map((r) => r.ruleId)).toEqual([
      "rule-active",
      "rule-awaiting",
      "rule-revoked",
      "rule-unbound",
    ]);
    expect(alphaGroup.subscriptions.map((s) => s.subscriptionId)).toEqual([SUB_BOT_ALPHA]);
    expect(alphaGroup.pendingApprovalCount).toBe(1);
    expect(alphaGroup.rules[1]?.summary.proposedEventHandlingLabel).toBe("Check latest state");
    expect(alphaGroup.rules.find((r) => r.ruleId === "rule-active")?.disclosureStatus).toBe(
      "granted",
    );
    expect(alphaGroup.rules.find((r) => r.ruleId === "rule-active")?.reportTarget?.valid).toBe(
      true,
    );
    expect(alphaGroup.rules.find((r) => r.ruleId === "rule-unbound")?.reportTarget?.valid).toBe(
      false,
    );

    const globalGrouped = selectGlobalAutomationsGroupedByBot(domainState, observationState, {
      nowMs: FIXED_NOW_MS,
    });
    expect(globalGrouped.botGroups.map((g) => g.botId)).toEqual([BOT_ALPHA, BOT_BETA]);
    expect(globalGrouped.unassignedGroup.label).toBe("No responsible Bot");
    expect(globalGrouped.unassignedGroup.deterministicRules.map((r) => r.ruleId)).toEqual([
      "rule-deterministic",
    ]);
    expect(globalGrouped.unassignedGroup.deterministicRules[0]?.historyGap).toBe(true);
    expect(globalGrouped.unassignedGroup.deterministicRules[0]?.historyGapReason).toBe(
      "retention_pruned",
    );
    expect(
      globalGrouped.unassignedGroup.standaloneSubscriptions.map((s) => s.subscriptionId),
    ).toEqual([SUB_STANDALONE, SUB_USER_PRIVATE]);
  });

  it("requires an active permission owner for both execution modes", () => {
    const domainState = makeDomainState();
    const observationState: ObservationProjectionState = {
      ...emptyObservationProjectionState,
      subscriptions: { [SUB_STANDALONE]: makeSubscription({ subscriptionId: SUB_STANDALONE }) },
    };

    expect(
      validateAutomationRuleInput(domainState, {
        title: "Morning review",
        executorKind: "bot_worker",
        responsibleBotId: null,
      }).ok,
    ).toBe(false);
    expect(
      validateAutomationRuleInput(domainState, {
        title: "Morning review",
        executorKind: "bot_worker",
        responsibleBotId: BOT_ARCHIVED,
      }).ok,
    ).toBe(false);
    expect(
      buildCreateAutomationRulePlan(domainState, observationState, {
        requestId: "req-missing-bot",
        subscriptionId: SUB_STANDALONE,
        title: "Model rule without owner",
        executorKind: "bot_worker",
        responsibleBotId: null,
      }).kind,
    ).toBe("invalid");
    expect(
      buildCreateAutomationRulePlan(domainState, observationState, {
        requestId: "req-det-no-bot",
        subscriptionId: SUB_STANDALONE,
        title: "Deterministic rule without owner",
        executorKind: "deterministic_workflow",
        responsibleBotId: null,
        workflowName: "sync-repo",
        workflowVersion: 7,
      }).kind,
    ).toBe("invalid");

    const deterministicRule = buildCreateAutomationRulePlan(domainState, observationState, {
      requestId: "req-det-valid",
      eventHandling: "each",
      subscriptionId: SUB_STANDALONE,
      title: "Deterministic sync",
      executorKind: "deterministic_workflow",
      responsibleBotId: BOT_ALPHA,
      workflowName: "sync-repo",
      workflowVersion: 7,
      reportTargetConversationId: CONV_ALPHA_MAIN,
    });
    expect(deterministicRule.kind).toBe("ready");
    if (deterministicRule.kind === "ready") {
      expect(deterministicRule.envelope.command).toBe("automation.rule.create");
      const payload = deterministicRule.envelope.payload as {
        responsibleBotId: BotId | null;
        workflowName: string | null;
        reportTargetConversationId: ConversationId | null;
      };
      expect(payload.responsibleBotId).toBe(BOT_ALPHA);
      expect(payload.workflowName).toBe("sync-repo");
      expect(payload).toMatchObject({ action: { workflowVersion: 7 } });
      expect(payload).not.toHaveProperty("action.eventHandling");
      expect(payload.reportTargetConversationId).toBe(CONV_ALPHA_MAIN);
    }
  });

  it("pins a workflow grant to its rule and source and excludes Worker grants and changed subscriptions", () => {
    const domain = makeDomainState();
    const source = makeSubscription({
      subscriptionId: SUB_BOT_ALPHA,
      ownerKind: "bot_private",
      ownerId: BOT_ALPHA,
      projectId: null,
    });
    const draft = makeRule({
      ruleId: ObservationRuleId.make("briefing"),
      workflowName: "brief",
      status: "awaiting_approval",
      executorKind: "deterministic_workflow",
      grantId: null,
      grantRevision: null,
      targetProjectId: null,
      action: {
        schemaVersion: 1,
        subject: "Briefing",
        params: {},
        toolIds: [],
        audience: { kind: "bot_private", botId: BOT_ALPHA },
        executorKind: "deterministic_workflow",
        workflowVersion: PositiveInt.make(2),
      },
    });
    const rule = {
      ...draft,
      pendingProposal: {
        ...makeProposal(draft.ruleId)!,
        proposedAction: draft.action,
        expectedGrantRevision: null,
      },
    };
    const state = {
      ...emptyObservationProjectionState,
      subscriptions: { [source.subscriptionId]: source },
      rules: { [rule.ruleId]: rule },
    };
    const plan = buildWorkflowGrantPlan(domain, state, rule, "grant-workflow");
    if (plan.kind !== "ready") throw new Error("Expected grant");
    const payload = plan.envelope.payload as Pick<AutomationGrant, "ceiling" | "grantId">;
    expect(payload.ceiling.allowedActions).toEqual([
      {
        schemaVersion: 1,
        executorKind: "deterministic_workflow",
        workflowName: "brief",
        workflowVersion: 2,
        audience: rule.action.audience,
      },
    ]);
    expect(payload.ceiling.allowedReportConversationIds).toEqual([CONV_ALPHA_MAIN]);
    const worker = { ...makeGrant(domain), projectId: null };
    const workflow = { ...worker, ...payload };
    const granted = {
      ...state,
      automationGrants: { [worker.grantId]: worker, [workflow.grantId]: workflow },
    };
    expect(resolveContinuousGrantState(granted, rule).matchingActiveGrants).toEqual([workflow]);
    expect(
      resolveContinuousGrantState(
        {
          ...granted,
          subscriptions: { [source.subscriptionId]: { ...source, filterDigest: "changed" } },
        },
        rule,
      ).matchingActiveGrants,
    ).toEqual([]);
  });

  it("builds native command envelopes across rules, grants, disclosures, subscriptions, and classifies receipts strictly", () => {
    const domainState = makeDomainState();
    const grantAlpha = makeGrant(domainState);
    const sub = makeSubscription({
      subscriptionId: SUB_USER_PRIVATE,
      ownerKind: "user_private",
      ownerId: "user",
      projectId: null,
    });
    const propRuleId = ObservationRuleId.make("rule-prop");
    const rule = makeRule({
      ruleId: propRuleId,
      status: "awaiting_approval",
      subscriptionId: SUB_USER_PRIVATE,
      targetProjectId: PROJ_ONE,
      grantId: null,
      grantRevision: null,
      pendingProposal: makeProposal(propRuleId),
    });
    const disclosure = makeDisclosure(rule.ruleId);
    const observationState: ObservationProjectionState = {
      ...emptyObservationProjectionState,
      subscriptions: { [SUB_USER_PRIVATE]: sub },
      rules: { [rule.ruleId]: rule },
      automationGrants: { [GRANT_ALPHA]: grantAlpha },
      disclosureGrants: { [DISC_PRIVATE]: disclosure },
    };

    const pausedRule = makeRule({ ruleId: rule.ruleId, status: "active" });
    const plans = [
      buildApproveAutomationProposalPlan(observationState, rule, GRANT_ALPHA, "r-approve"),
      buildRejectAutomationProposalPlan(rule, "r-reject"),
      buildToggleAutomationRulePlan(pausedRule, false, "r-pause"),
      buildDeleteAutomationRulePlan(rule, "r-del"),
      buildUpdateAutomationRulePlan(domainState, rule, { requestId: "r-upd", title: "Renamed" }),
      buildUpdateReportTargetPlan(domainState, rule, null, "r-tgt"),
      buildApproveContinuousGrantPlan(domainState, observationState, {
        requestId: "r-grant",
        botId: BOT_BETA,
      }),
      buildRevokeContinuousGrantPlan(grantAlpha, "r-rev-grant"),
      buildGrantUserPrivateDisclosurePlan(domainState, sub, {
        requestId: "r-disc",
        targetBotId: BOT_ALPHA,
        ruleId: rule.ruleId,
      }),
      buildRevokeUserPrivateDisclosurePlan(disclosure, "r-rev-disc"),
      buildCreateObservationSubscriptionPlan(domainState, {
        requestId: "r-sub-create",
        sourceKind: "builtin.pull-request",
        targetKey: "repo:github.com/exodus/app",
        credentialScopeKey: "checked-project-scope",
        filterDigest:
          '{"author":null,"baseBranch":null,"includeDrafts":true,"labels":[],"state":"open","viewerLogin":null}',
        ownerKind: "project",
        projectId: PROJ_ONE,
      }),
      buildUpdateObservationSubscriptionPlan(sub, { requestId: "r-sub-upd", targetKey: "k2" }),
      buildToggleObservationSubscriptionPlan(sub, false, "r-sub-pause"),
      buildDeleteObservationSubscriptionPlan(sub, "r-sub-del"),
    ];
    expect(plans.every((p) => p.kind === "ready")).toBe(true);

    const acceptedReceipt = {
      requestId: RequestId.make("req-ok"),
      receiptId: "rcpt-ok",
      command: "automation.rule.create",
      outcome: { kind: "success", value: { ok: true } },
      createdAt: FIXED_ISO,
    } as unknown as CommandReceipt;
    expect(classifyAutomationCommandResult({ _tag: "Success", value: acceptedReceipt }).kind).toBe(
      "accepted",
    );

    const conflictReceipt = {
      requestId: RequestId.make("req-conflict"),
      receiptId: "rcpt-conflict",
      command: "automation.rule.pause",
      outcome: {
        kind: "error",
        error: { _tag: "version_conflict", expectedVersion: 2, actualVersion: 1 } as CommandError,
      },
      createdAt: FIXED_ISO,
    } as unknown as CommandReceipt;
    const rejectedOutcome = classifyAutomationCommandResult({
      _tag: "Success",
      value: conflictReceipt,
    });
    expect(rejectedOutcome.kind).toBe("error");
    if (rejectedOutcome.kind === "error") {
      expect(rejectedOutcome.reason).toBe("rejected");
      expect(rejectedOutcome.errorTag).toBe("version_conflict");
    }
    expect(classifyAutomationCommandResult(null).kind).toBe("error");
  });
});

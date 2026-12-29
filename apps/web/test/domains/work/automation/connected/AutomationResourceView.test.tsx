// @effect-diagnostics nodeBuiltinImport:off - verifies automation stylesheet token contract on disk.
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
import type { AutomationGrant } from "@exodus/contracts/automation";
import type {
  ObservationCursor,
  ObservationInstant,
  ObservationRule,
  ObservationSubscription,
} from "@exodus/contracts/observation";
import type {
  CommandEnvelope,
  CommandError,
  CommandReceipt,
} from "@exodus/contracts/protocol/command";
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
} from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  buildDefaultAutomationGrantCeiling,
  buildUpdateAutomationRulePlan,
} from "~/domains/work/automation/connected/automationProjection";
import { submitConnectedAutomationEditor } from "~/domains/work/automation/connected/ConnectedAutomationEditorModal";
import type { AutomationEditorRecovery } from "~/domains/work/automation/connected/automationEditorSubmit";
import { emptySubscriptionSourceDraft } from "~/domains/work/automation/sources/subscriptionSourceConfig";
import { AutomationSettingsContext } from "~/domains/work/automation/GlobalAutomationsList";
import * as AutomationResourceViewModule from "~/domains/work/automation/connected/AutomationResourceView";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function renderWithGT(node: ReactNode): string {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

const AutomationResourceView = AutomationResourceViewModule.default;
const { ConnectedGlobalAutomations } = AutomationResourceViewModule;

const FIXED_ISO = "2026-11-30T10:00:00.000Z" as ObservationInstant;
const BOT_ALPHA = BotId.make("bot-alpha");
const CONV_ALPHA_MAIN = ConversationId.make("conv-alpha-main");
const PROJ_ONE = ProjectId.make("proj-one");
const SUB_BOT = ObservationSubscriptionId.make("sub-bot");
const SUB_ENV = ObservationSubscriptionId.make("sub-env");
const GRANT_ALPHA = AutomationGrantId.make("grant-alpha");

function acceptedResult(command: CommandEnvelope["command"]) {
  const receipt = {
    requestId: RequestId.make("req-ok"),
    receiptId: "rcpt-ok",
    command,
    outcome: { kind: "success", value: { ok: true } },
    createdAt: FIXED_ISO,
  } as unknown as CommandReceipt;
  return { _tag: "Success" as const, value: receipt };
}

function rejectedResult(
  command: CommandEnvelope["command"],
  tag: CommandError["_tag"] = "permission_denied",
) {
  const receipt = {
    requestId: RequestId.make("req-err"),
    receiptId: "rcpt-err",
    command,
    outcome: {
      kind: "error",
      error: { _tag: tag, message: "Denied" } as unknown as CommandError,
    },
    createdAt: FIXED_ISO,
  } as unknown as CommandReceipt;
  return { _tag: "Success" as const, value: receipt };
}

function makeFixtureState(): {
  readonly domainState: DomainProjectionState;
  readonly observationState: ObservationProjectionState;
} {
  const domainState: DomainProjectionState = {
    ...emptyDomainProjectionState,
    bots: {
      [BOT_ALPHA]: {
        botId: BOT_ALPHA,
        name: "Alpha",
        avatar: "ember",
        identityColor: "ember",
        defaultModel: null,
        lifecycle: "active",
        deletionBarrierAt: null,
        isMain: true,
        version: EntityVersion.make(1),
        createdAt: FIXED_ISO,
        updatedAt: FIXED_ISO,
      },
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

  const grantAlpha: AutomationGrant = {
    grantId: GRANT_ALPHA,
    botId: BOT_ALPHA,
    projectId: null,
    revision: Revision.make(1),
    ceiling: buildDefaultAutomationGrantCeiling({ domainState, botId: BOT_ALPHA, projectId: null }),
    commandRequestId: RequestId.make("req-grant"),
    createdAt: FIXED_ISO,
    revokedAt: null,
    updatedAt: FIXED_ISO,
  };

  const botSub: ObservationSubscription = {
    subscriptionId: SUB_BOT,
    sourceKind: "builtin.schedule",
    targetKey: "alpha-morning",
    credentialScopeKey: "default",
    filterDigest: "default",
    ownerKind: "bot_private",
    ownerId: BOT_ALPHA,
    projectId: null,
    exclusiveBotId: BOT_ALPHA,
    schedule: { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] },
    nextDueAt: null,
    status: "active",
    version: EntityVersion.make(1),
    createdAt: FIXED_ISO,
    updatedAt: FIXED_ISO,
  };

  const envSub: ObservationSubscription = {
    subscriptionId: SUB_ENV,
    sourceKind: "builtin.pull-request",
    targetKey: "repo:exodus/app",
    credentialScopeKey: "default",
    filterDigest: "default",
    ownerKind: "project",
    ownerId: PROJ_ONE,
    projectId: PROJ_ONE,
    exclusiveBotId: null,
    schedule: null,
    nextDueAt: null,
    status: "active",
    version: EntityVersion.make(1),
    createdAt: FIXED_ISO,
    updatedAt: FIXED_ISO,
  };

  const envCursor: ObservationCursor = {
    subscriptionId: SUB_ENV,
    cursorValue: "cur-1",
    coverageMode: "history_gap",
    coveredFromAt: null,
    coveredThroughAt: FIXED_ISO,
    gapReason: "cursor_expired",
    lastSyncAt: FIXED_ISO,
    version: EntityVersion.make(1),
  };

  const baseRuleDefaults = {
    targetProjectId: null,
    workflowName: null,
    creatorKind: "user" as const,
    grantId: null,
    grantRevision: null,
    pendingProposal: null,
    resumeAfterSequence: null,
    coalesceWindowMs: NonNegativeInt.make(0),
    offlineCatchupEnabled: false,
    maxWakesPerWindow: PositiveInt.make(10),
    quotaWindowMs: PositiveInt.make(60_000),
    version: EntityVersion.make(1),
    createdAt: FIXED_ISO,
    updatedAt: FIXED_ISO,
  };

  const awaitingAction: ObservationRule["action"] = {
    schemaVersion: 1,
    executorKind: "bot_worker",
    subject: "Alpha Morning Review",
    params: {},
    toolIds: [],
    audience: { kind: "bot_private", botId: BOT_ALPHA },
    reportTargetConversationId: CONV_ALPHA_MAIN,
  };

  const awaitingRule: ObservationRule = {
    ...baseRuleDefaults,
    ruleId: ObservationRuleId.make("rule-awaiting"),
    subscriptionId: SUB_BOT,
    executorKind: "bot_worker",
    responsibleBotId: BOT_ALPHA,
    status: "awaiting_approval",
    action: awaitingAction,
    reportTargetConversationId: CONV_ALPHA_MAIN,
    pendingProposal: {
      schemaVersion: 1,
      proposalDigest: "digest-alpha",
      expectedRuleVersion: EntityVersion.make(1),
      expectedGrantRevision: Revision.make(1),
      requestId: RequestId.make("prop-1"),
      proposedAction: awaitingAction,
    },
  };

  const deterministicRule: ObservationRule = {
    ...baseRuleDefaults,
    ruleId: ObservationRuleId.make("rule-det"),
    subscriptionId: SUB_ENV,
    executorKind: "deterministic_workflow",
    responsibleBotId: null,
    targetProjectId: PROJ_ONE,
    workflowName: "pr-webhook-relay",
    status: "unbound",
    action: {
      schemaVersion: 1,
      executorKind: "deterministic_workflow",
      subject: "PR relay workflow",
      params: {},
      toolIds: [],
      audience: { kind: "project", projectId: PROJ_ONE },
      workflowVersion: PositiveInt.make(1),
    },
    reportTargetConversationId: null,
  };

  return {
    domainState,
    observationState: {
      ...emptyObservationProjectionState,
      subscriptions: { [SUB_BOT]: botSub, [SUB_ENV]: envSub },
      cursors: { [SUB_ENV]: envCursor },
      rules: {
        [awaitingRule.ruleId]: awaitingRule,
        [deterministicRule.ruleId]: deterministicRule,
      },
      automationGrants: { [GRANT_ALPHA]: grantAlpha },
    },
  };
}

describe("AutomationResourceView and ConnectedGlobalAutomations", () => {
  it("exports AutomationResourceView only as default export alongside named ConnectedGlobalAutomations", () => {
    expect("AutomationResourceView" in AutomationResourceViewModule).toBe(false);
    expect(typeof AutomationResourceView).toBe("function");
    expect(typeof ConnectedGlobalAutomations).toBe("function");

    const html = renderWithGT(
      <AutomationResourceView
        resource={{ kind: "automation" }}
        container="activity"
        visible={true}
      />,
    );
    expect(html).toContain('data-slot="global-automations-list"');
    expect(html).toContain('data-container="activity"');
    expect(html).not.toContain('data-slot="automation-resource-view"');
    expect(html).not.toContain('data-slot="connected-automations-view"');
    expect(html).toContain("Automations &amp; subscriptions");
  });

  it("renders Bot groups, No responsible Bot group, grants, history_gap warning, and GlobalAutomationsList states", () => {
    const { domainState, observationState } = makeFixtureState();
    const html = renderWithGT(
      <ConnectedGlobalAutomations
        domainState={domainState}
        observationState={observationState}
        projects={[{ id: PROJ_ONE, title: "Project One" }]}
        dispatchCommand={vi.fn(async (envelope: CommandEnvelope) =>
          acceptedResult(envelope.command),
        )}
      />,
    );

    expect(html.match(/data-slot="global-automations-list"/gu)).toHaveLength(1);
    expect(html).not.toContain('data-slot="connected-automations-view"');
    expect(html).toContain("Alpha");
    expect(html).toContain("No responsible Bot");
    expect(html).toContain("automation-history-gap-banner");
    expect(html).toContain("History gap: cursor_expired");
    expect(html).toContain("Awaiting approval");
    expect(html).toContain("Unbound");
    expect(html).toContain("Continuous execution grant active");
    expect(html).toContain("Approve rule");
    expect(html).toContain("Revoke grant");

    const loadingHtml = renderWithGT(
      <ConnectedGlobalAutomations
        domainState={domainState}
        observationState={observationState}
        status="loading"
      />,
    );
    expect(loadingHtml.match(/data-slot="global-automations-list"/gu)).toHaveLength(1);
    expect(loadingHtml).toContain('data-status="loading"');
  });

  it("keeps automation.css strictly tokenized and free of hardcoded colors after folding connected styles", () => {
    const css = NodeFS.readFileSync(
      NodePath.resolve(
        import.meta.dirname,
        "../../../../../src/domains/work/automation/automation.css",
      ),
      "utf8",
    );
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\brgba?\s*\(/i);
    expect(css).not.toMatch(/\bhsla?\s*\(/i);
    expect(css).not.toMatch(/\boklch\s*\(/i);
    expect(css).toContain('data-slot="automation-report-card"');
    expect(css).toContain('data-slot="automation-grant-row"');
    expect(css).toContain('data-slot="automation-editor-body"');
    expect(css).not.toContain("connected-automations-");
  });

  it("checks the responsible Bot before dispatching a rule", async () => {
    const { domainState, observationState } = makeFixtureState();
    const rejectedDispatch = vi.fn(async (envelope: CommandEnvelope) =>
      rejectedResult(envelope.command, "permission_denied"),
    );

    const invalidOutcome = await submitConnectedAutomationEditor({
      domainState,
      observationState,
      dispatchCommand: rejectedDispatch,
      values: {
        mode: "rule",
        title: "Unowned model rule",
        executorKind: "bot_worker",
        responsibleBotId: null,
        reportTargetConversationId: null,
        subscriptionSelection: SUB_ENV,
        sourceKind: "builtin.schedule",
        targetKey: "daily",
        ownerKind: "user_private",
        projectId: null,
        roomId: null,
        schedulePreset: "weekdays_0900",
      },
    });
    expect(invalidOutcome.kind).toBe("error");
    expect(rejectedDispatch).not.toHaveBeenCalled();
  });

  it("preserves, replaces or explicitly clears a workflow matter without changing its inputs", () => {
    const { domainState, observationState } = makeFixtureState();
    const original = observationState.rules["rule-det"]!;
    const rule: ObservationRule = {
      ...original,
      responsibleBotId: BOT_ALPHA,
      status: "active",
      action: { ...original.action, matterId: "work-a" },
    };
    for (const matterId of [undefined, "work-b", null]) {
      const plan = buildUpdateAutomationRulePlan(domainState, rule, {
        requestId: "change-rule",
        title: rule.action.subject,
        matterId,
      });
      if (plan.kind !== "ready" || plan.envelope.command !== "automation.rule.update")
        throw new Error("Expected a workflow update");
      const { action } = plan.envelope.payload;
      expect(action?.params).toEqual(original.action.params);
      expect(action?.workflowVersion).toEqual(original.action.workflowVersion);
      if (matterId === null) expect(action).not.toHaveProperty("matterId");
      else expect(action?.matterId).toBe(matterId ?? "work-a");
    }
  });

  it("preserves worker handling on unrelated edits and omits it when reset to lookup", () => {
    const { domainState, observationState } = makeFixtureState();
    const original = observationState.rules["rule-awaiting"]!;
    const rule: ObservationRule = {
      ...original,
      status: "active",
      pendingProposal: null,
      action: { ...original.action, eventHandling: "each" },
    };
    for (const eventHandling of [undefined, null]) {
      const plan = buildUpdateAutomationRulePlan(domainState, rule, {
        requestId: "rename",
        title: "Renamed",
        eventHandling,
      });
      if (plan.kind !== "ready" || plan.envelope.command !== "automation.rule.update")
        throw new Error("Expected a rule update");
      const { action } = plan.envelope.payload;
      if (eventHandling === null) expect(action).not.toHaveProperty("eventHandling");
      else expect(action?.eventHandling).toBe("each");
    }
  });

  it("reconciles lost receipts and retries only the rejected rule with the returned subscription", async () => {
    const { domainState, observationState } = makeFixtureState();
    const subscription = {
      ...observationState.subscriptions[SUB_BOT]!,
      subscriptionId: ObservationSubscriptionId.make("server-existing"),
    };
    const rule = {
      ...observationState.rules["rule-awaiting"]!,
      subscriptionId: subscription.subscriptionId,
    };
    let recovery: AutomationEditorRecovery | undefined;
    let selection = "__new_trigger__";
    let reply:
      | "missing"
      | "wrong_scope"
      | "denied"
      | "lost"
      | "awaiting"
      | "wrong_matter"
      | "wrong_handling" = "missing";
    let available = true;
    const dispatch = vi.fn(async (envelope: CommandEnvelope) => {
      if (reply === "missing") return acceptedResult(envelope.command);
      const receipt = {
        requestId: envelope.requestId,
        command: envelope.command,
        receiptId: "host-receipt",
        createdAt: FIXED_ISO,
      };
      if (envelope.command === "observation.subscription.create") {
        const value = {
          subscription:
            reply === "wrong_scope" ? { ...subscription, ownerId: "other" } : subscription,
        };
        return { ...receipt, outcome: { kind: "success", value } };
      }
      if (reply === "lost") throw new Error("connection lost");
      if (reply === "denied")
        return { ...receipt, outcome: { kind: "error", error: { _tag: "permission_denied" } } };
      const proposal = rule.pendingProposal!;
      const proposedAction = {
        ...proposal.proposedAction,
        eventHandling: reply === "wrong_handling" ? "latest" : "each",
        matterId: reply === "wrong_matter" ? "work-b" : "work-a",
      };
      const updated = { ...rule, pendingProposal: { ...proposal, proposedAction } };
      return {
        ...receipt,
        outcome: { kind: "success", value: { rule: updated, approvalRequired: true } },
      };
    });
    const submit = () =>
      submitConnectedAutomationEditor({
        domainState,
        observationState,
        dispatchCommand: dispatch,
        canAssignMatter: (id) => available && id === "work-a",
        recovery,
        onRecoveryChange: (next) => {
          recovery = next;
          if (next?.subscription) selection = next.subscription.subscriptionId;
        },
        values: {
          mode: "rule",
          title: rule.action.subject,
          matterId: "work-a",
          eventHandling: "each",
          executorKind: "bot_worker",
          responsibleBotId: BOT_ALPHA,
          reportTargetConversationId: CONV_ALPHA_MAIN,
          subscriptionSelection: selection,
          sourceKind: subscription.sourceKind,
          targetKey: subscription.targetKey,
          ownerKind: subscription.ownerKind,
          projectId: PROJ_ONE,
          roomId: null,
          schedulePreset: "weekdays_0900",
        },
      });
    expect(await submit()).toMatchObject({ kind: "error", reason: "unknown_outcome" });
    expect(dispatch).toHaveBeenCalledTimes(1);
    reply = "wrong_scope";
    expect(await submit()).toMatchObject({ kind: "error", reason: "unknown_outcome" });
    expect(dispatch).toHaveBeenCalledTimes(2);
    reply = "denied";
    available = false;
    expect(await submit()).toMatchObject({
      kind: "error",
      reason: "rejected",
      message: expect.stringContaining("Subscription saved. Choose an active matter"),
    });
    expect(dispatch).toHaveBeenCalledTimes(3);
    available = true;
    expect(await submit()).toMatchObject({
      kind: "error",
      reason: "rejected",
      message: expect.stringContaining("Subscription saved"),
    });
    expect(selection).toBe(subscription.subscriptionId);
    reply = "lost";
    expect(await submit()).toMatchObject({ kind: "error", reason: "unknown_outcome" });
    available = false;
    reply = "wrong_matter";
    expect(await submit()).toMatchObject({ kind: "error", reason: "unknown_outcome" });
    reply = "wrong_handling";
    expect(await submit()).toMatchObject({ kind: "error", reason: "unknown_outcome" });
    reply = "awaiting";
    expect(await submit()).toMatchObject({
      kind: "accepted",
      value: { approvalRequired: true, rule: { status: "awaiting_approval" } },
    });
    const calls = dispatch.mock.calls.map(([command]) => command);
    expect(calls.map(({ command }) => command)).toEqual([
      "observation.subscription.create",
      "observation.subscription.create",
      "observation.subscription.create",
      "automation.rule.create",
      "automation.rule.create",
      "automation.rule.create",
      "automation.rule.create",
      "automation.rule.create",
    ]);
    expect(calls[0]?.payload).not.toHaveProperty("subscriptionId");
    expect(JSON.stringify(calls[0])).not.toContain("work-a");
    expect(calls[0]).toEqual(calls[1]);
    expect(calls[0]).toEqual(calls[2]);
    expect(calls[3]?.payload).toMatchObject({
      action: {
        matterId: "work-a",
        eventHandling: "each",
        params: {},
        subject: rule.action.subject,
      },
      subscriptionId: subscription.subscriptionId,
      targetProjectId: null,
    });
    expect(calls[3]?.requestId).not.toBe(calls[4]?.requestId);
    expect(calls[4]).toEqual(calls[5]);
    expect(calls[4]).toEqual(calls[6]);
    expect(calls[4]).toEqual(calls[7]);
  });

  it("uses the current selection without reading a hidden source draft or restarting paused subscriptions", async () => {
    const { domainState, observationState } = makeFixtureState();
    const dispatchCommand = vi.fn();
    const values = {
      mode: "rule",
      title: "Existing trigger",
      executorKind: "bot_worker",
      responsibleBotId: BOT_ALPHA,
      reportTargetConversationId: null,
      subscriptionSelection: SUB_ENV,
      sourceKind: "external.news",
      sourceDraft: emptySubscriptionSourceDraft(),
      targetKey: "",
      ownerKind: "user_private",
      projectId: null,
      roomId: null,
      schedulePreset: "none",
    } as const;
    const subscription = observationState.subscriptions[SUB_ENV]!;
    const outcome = await submitConnectedAutomationEditor({
      values,
      domainState,
      dispatchCommand,
      observationState: {
        ...observationState,
        subscriptions: {
          [SUB_ENV]: { ...subscription, status: "paused", version: EntityVersion.make(2) },
        },
      },
      recovery: { subscription },
    });
    expect(outcome).toMatchObject({ kind: "error", message: expect.stringContaining("paused") });
    expect(dispatchCommand).not.toHaveBeenCalled();
    await submitConnectedAutomationEditor({
      domainState,
      observationState,
      dispatchCommand,
      values,
    });
    expect(dispatchCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        command: "automation.rule.create",
        payload: expect.objectContaining({ subscriptionId: SUB_ENV, targetProjectId: PROJ_ONE }),
      }),
    );
    expect(dispatchCommand.mock.calls[0]?.[0].payload.action).not.toHaveProperty("matterId");
  });
});

describe("Settings automation hierarchy", () => {
  it("lets Settings own the title while preserving actions, warnings and the directory", () => {
    const { domainState, observationState } = makeFixtureState();
    const html = renderWithGT(
      <AutomationSettingsContext value="automations">
        <ConnectedGlobalAutomations
          domainState={domainState}
          observationState={observationState}
          projects={[{ id: PROJ_ONE, title: "Project One" }]}
          dispatchCommand={vi.fn(async (envelope: CommandEnvelope) =>
            acceptedResult(envelope.command),
          )}
        />
      </AutomationSettingsContext>,
    );
    expect(html).not.toContain('data-slot="global-automations-heading"');
    expect(html.match(/New automation/gu)).toHaveLength(1);
    expect(html.match(/New subscription/gu)).toHaveLength(1);
    expect(html).toContain('<details data-slot="settings-secondary-disclosure">');
    expect(html).not.toContain('<details data-slot="settings-secondary-disclosure" open');
    expect(html).toContain("History gap: cursor_expired");
    expect(html).toContain("Awaiting approval");
    expect(html).toContain("Revoke grant");
    expect(html).toContain("Alpha");
  });

  it("exposes subscriptions without rule creation on the monitoring page", () => {
    const { domainState, observationState } = makeFixtureState();
    const html = renderWithGT(
      <AutomationSettingsContext value="observation">
        <ConnectedGlobalAutomations
          domainState={domainState}
          observationState={observationState}
          projects={[]}
          dispatchCommand={vi.fn()}
        />
      </AutomationSettingsContext>,
    );
    expect(html).toContain("Observation subscriptions");
    expect(html).toContain('data-subscription-id="sub-env"');
    expect(html).toContain('data-subscription-id="sub-bot"');
    expect(html).toContain("Subscribe");
    expect(html).not.toContain("New automation");
    expect(html).not.toContain("Deterministic rules");
  });

  it("shows one calm empty state instead of repeating creation actions for three empty categories", () => {
    const html = renderWithGT(
      <AutomationSettingsContext value="automations">
        <ConnectedGlobalAutomations
          domainState={emptyDomainProjectionState}
          observationState={emptyObservationProjectionState}
          projects={[]}
          dispatchCommand={vi.fn()}
        />
      </AutomationSettingsContext>,
    );
    expect(html).toContain('data-slot="settings-automation-empty"');
    expect(html.match(/New automation/gu)).toHaveLength(1);
    expect(html.match(/New subscription/gu)).toHaveLength(1);
    expect(html).not.toContain("New rule");
    expect(html).not.toContain('data-slot="global-automations-heading"');
  });

  it("keeps retained automations readable during reconnect replay while disabling creation actions", () => {
    const { domainState, observationState } = makeFixtureState();
    const html = renderWithGT(
      <ConnectedGlobalAutomations
        domainState={{ ...domainState, replaying: true }}
        observationState={observationState}
        projects={[]}
        dispatchCommand={vi.fn()}
      />,
    );
    expect(html).toContain('data-testid="automation-syncing-banner"');
    expect(html).toContain("Alpha");
    expect(html).toMatch(/disabled=""[^>]*>.*New automation/);
    expect(html).toMatch(/disabled=""[^>]*>.*New subscription/);
  });
});

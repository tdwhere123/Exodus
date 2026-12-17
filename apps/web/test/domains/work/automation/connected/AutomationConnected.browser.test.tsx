import { SecretProviderId } from "@exodus/contracts/access";
import { GMAIL_READONLY_SCOPE, gmailConfigFromRecord } from "@exodus/contracts/observation";
import {
  emptyObservationProjectionState,
  type ObservationProjectionState,
} from "@exodus/client-runtime/observation";
import {
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import type {
  AutomationGrant,
  AutomationReportCardL1 as AutomationReportCardL1Data,
} from "@exodus/contracts/automation";
import type {
  ObservationInstant,
  ObservationRule,
  ObservationSourceCatalogEntry,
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
  type AutomationReportId,
  type ObservationDeliveryId,
  type SourceId,
  type WorkItemId,
} from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { EXODUS_VIEW_MANIFESTS } from "~/space/exodusViewManifests";
import { createSpaceStore, defaultSpaceStore, SpaceStoreContext } from "~/space/spaceStore";
import { render } from "../../../../render";
import { AutomationReportCardL1 } from "~/domains/work/automation/connected/AutomationReportCardL1";
import { ConnectedGlobalAutomations } from "~/domains/work/automation/connected/AutomationResourceView";
import { ConnectedAutomationEditorModal } from "~/domains/work/automation/connected/ConnectedAutomationEditorModal";
import { buildDefaultAutomationGrantCeiling } from "~/domains/work/automation/connected/automationProjection";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const FIXED_ISO = "2026-11-30T10:00:00.000Z" as ObservationInstant;
const BOT_ALPHA = BotId.make("bot-alpha");
const CONV_MAIN = ConversationId.make("conv-alpha-main");
const PROJ_ONE = ProjectId.make("proj-one");
const SUB_BOT = ObservationSubscriptionId.make("sub-bot");
const GRANT_ALPHA = AutomationGrantId.make("grant-alpha");
const RULE_AWAITING = ObservationRuleId.make("rule-awaiting");

function makeAcceptedReceipt(command: CommandEnvelope["command"]) {
  return {
    _tag: "Success" as const,
    value: {
      requestId: RequestId.make("req-ok"),
      receiptId: "rcpt-ok",
      command,
      outcome: { kind: "success", value: { ok: true } },
      createdAt: FIXED_ISO,
    } as unknown as CommandReceipt,
  };
}

function subscriptionCreatePayload(call: unknown): {
  readonly sourceKind: string;
  readonly targetKey: string;
  readonly credentialScopeKey: string;
  readonly filterDigest: string;
  readonly ownerKind: string;
} {
  if (typeof call !== "object" || call === null || !("payload" in call)) {
    throw new Error("expected a subscription create envelope");
  }
  const payload = call.payload;
  if (
    typeof payload !== "object" ||
    payload === null ||
    !("targetKey" in payload) ||
    typeof payload.targetKey !== "string" ||
    !("filterDigest" in payload) ||
    typeof payload.filterDigest !== "string"
  ) {
    throw new Error("expected a subscription create payload");
  }
  return payload as {
    readonly sourceKind: string;
    readonly targetKey: string;
    readonly credentialScopeKey: string;
    readonly filterDigest: string;
    readonly ownerKind: string;
  };
}

function makeRejectedReceipt(command: CommandEnvelope["command"]) {
  return {
    _tag: "Success" as const,
    value: {
      requestId: RequestId.make("req-err"),
      receiptId: "rcpt-err",
      command,
      outcome: {
        kind: "error",
        error: { _tag: "permission_denied", message: "Denied" } as unknown as CommandError,
      },
      createdAt: FIXED_ISO,
    } as unknown as CommandReceipt,
  };
}

function makeState(): {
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
      [CONV_MAIN]: {
        conversationId: CONV_MAIN,
        kind: "main",
        botId: BOT_ALPHA,
        version: EntityVersion.make(1),
        createdAt: FIXED_ISO,
        updatedAt: FIXED_ISO,
      },
    },
  };
  const grant: AutomationGrant = {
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
  const sub: ObservationSubscription = {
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
  const ruleAction: ObservationRule["action"] = {
    schemaVersion: 1,
    executorKind: "bot_worker",
    subject: "Alpha Morning Review",
    params: {},
    toolIds: [],
    audience: { kind: "bot_private", botId: BOT_ALPHA },
    reportTargetConversationId: CONV_MAIN,
  };
  const rule: ObservationRule = {
    ruleId: RULE_AWAITING,
    subscriptionId: SUB_BOT,
    executorKind: "bot_worker",
    responsibleBotId: BOT_ALPHA,
    targetProjectId: null,
    workflowName: null,
    creatorKind: "user",
    grantId: null,
    grantRevision: null,
    status: "awaiting_approval",
    action: ruleAction,
    reportTargetConversationId: CONV_MAIN,
    pendingProposal: {
      schemaVersion: 1,
      proposalDigest: "digest-alpha",
      expectedRuleVersion: EntityVersion.make(1),
      expectedGrantRevision: Revision.make(1),
      requestId: RequestId.make("prop-1"),
      proposedAction: ruleAction,
    },
    resumeAfterSequence: null,
    coalesceWindowMs: NonNegativeInt.make(0),
    offlineCatchupEnabled: false,
    maxWakesPerWindow: PositiveInt.make(10),
    quotaWindowMs: PositiveInt.make(60_000),
    version: EntityVersion.make(1),
    createdAt: FIXED_ISO,
    updatedAt: FIXED_ISO,
  };
  return {
    domainState,
    observationState: {
      ...emptyObservationProjectionState,
      subscriptions: { [SUB_BOT]: sub },
      rules: { [RULE_AWAITING]: rule },
      automationGrants: { [GRANT_ALPHA]: grant },
    },
  };
}

describe("Automation connected browser interactions", () => {
  it("finds a workflow among many rules and keeps the filter when returning without a write", async () => {
    const { domainState, observationState } = makeState();
    const dispatchCommand = vi.fn();
    const original = observationState.rules[RULE_AWAITING]!;
    const rules = { ...observationState.rules };
    for (let index = 1; index <= 18; index++) {
      const ruleId = ObservationRuleId.make("scheduled-" + index);
      rules[ruleId] = {
        ...original,
        ruleId,
        status: "active",
        pendingProposal: null,
        responsibleBotId: null,
        executorKind: "deterministic_workflow",
        workflowName: "digest-" + index,
        targetProjectId: PROJ_ONE,
        reportTargetConversationId: null,
        action: {
          schemaVersion: 1,
          subject: "Summary " + index,
          executorKind: "deterministic_workflow",
          workflowVersion: PositiveInt.make(2),
          audience: { kind: "project", projectId: PROJ_ONE },
          params: {},
          toolIds: [],
        },
      };
    }
    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConnectedGlobalAutomations
          domainState={domainState}
          observationState={{ ...observationState, rules }}
          projects={[]}
          dispatchCommand={dispatchCommand}
        />
      </GTProvider>,
    );
    const search = screen.getByRole("searchbox", { name: "Search rules, workflows and Bots" });
    await search.fill("not found");
    await expect.element(screen.getByText("No matching automations.")).toBeVisible();
    await search.fill("DIGEST-18");
    await expect.element(screen.getByText("Summary 17")).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "digest-18@2" }).click();
    await expect
      .element(screen.getByRole("tab", { name: "Workflows" }))
      .toHaveAttribute("aria-selected", "true");
    await screen.getByRole("tab", { name: "Rules", exact: true }).click();
    await expect.element(search).toHaveValue("DIGEST-18");
    await expect.element(screen.getByText("Summary 18")).toBeVisible();
    expect(dispatchCommand).not.toHaveBeenCalled();
  });

  it("writes only to conversation draft when clicking Reference in chat on AutomationReportCardL1", async () => {
    const interactionStore = createInteractionTargetStore({ storage: null });
    interactionStore.setExplicitTarget({ conversationId: CONV_MAIN }, "user-select");
    const setExplicitTargetSpy = vi.spyOn(interactionStore, "setExplicitTarget");
    const onInspectRule = vi.fn();
    const card: AutomationReportCardL1Data = {
      kind: "automation_report",
      reportId: "report-1" as AutomationReportId,
      ruleId: RULE_AWAITING,
      deliveryId: "deliv-1" as ObservationDeliveryId,
      workItemId: "work-1" as WorkItemId,
      targetConversationId: CONV_MAIN,
      responsibleBotId: BOT_ALPHA,
      author: { kind: "automation", ruleId: RULE_AWAITING, label: "Morning review" },
      source: { sourceId: "src-1" as SourceId, revision: Revision.make(1) },
      deliveryStatus: "delivered",
      title: "Checks green",
      summary: "All checks passed overnight.",
      evidenceRefs: [],
      withheldReason: null,
      version: EntityVersion.make(1),
      createdAt: FIXED_ISO,
      updatedAt: FIXED_ISO,
    };

    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <AutomationReportCardL1
          card={card}
          interactionStore={interactionStore}
          onInspectRule={onInspectRule}
        />
      </GTProvider>,
    );

    await screen.getByRole("button", { name: "Inspect rule" }).click();
    expect(onInspectRule).toHaveBeenCalledWith(RULE_AWAITING);

    await screen.getByRole("button", { name: "Reference in chat" }).click();
    expect(interactionStore.getDraft(CONV_MAIN)?.text).toContain("[Automation: Morning review]");
    expect(setExplicitTargetSpy).not.toHaveBeenCalled();
  });

  it("enables workflows only in the hosting workspace without dispatching a rule", async () => {
    const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
    using globalEnable = vi.spyOn(defaultSpaceStore, "setViewKindEnabled").mockReturnValue(false);
    const { domainState, observationState } = makeState();
    const dispatchCommand = vi.fn();
    try {
      await using screen = await render(
        <GTProvider locale="en" translations={{ en: {} }}>
          <SpaceStoreContext value={store}>
            <ConnectedGlobalAutomations
              domainState={domainState}
              observationState={observationState}
              projects={[]}
              dispatchCommand={dispatchCommand}
            />
          </SpaceStoreContext>
        </GTProvider>,
      );
      await screen.getByRole("tab", { name: "Workflows", exact: true }).click();
      const enable = screen.getByRole("button", { name: "Enable workflow view" });
      await enable.click();
      await expect.element(enable).not.toBeInTheDocument();
      expect(store.registry.isEnabled("workflow")).toBe(true);
      expect(globalEnable).not.toHaveBeenCalled();
      expect(dispatchCommand).not.toHaveBeenCalled();
    } finally {
      store.dispose();
    }
  });

  it("dispatches proposal confirmation and grant revocation from ConnectedGlobalAutomations", async () => {
    const { domainState, observationState } = makeState();
    const dispatchCommand = vi.fn(async (envelope: CommandEnvelope) =>
      makeAcceptedReceipt(envelope.command),
    );

    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConnectedGlobalAutomations
          domainState={domainState}
          observationState={observationState}
          projects={[{ id: PROJ_ONE, title: "Project One" }]}
          dispatchCommand={dispatchCommand}
        />
      </GTProvider>,
    );

    await screen.getByRole("tab", { name: "Workflows", exact: true }).click();
    await screen.getByRole("tab", { name: "Run history", exact: true }).click();
    expect(dispatchCommand).not.toHaveBeenCalled();
    await screen.getByRole("tab", { name: "Rules", exact: true }).click();
    await screen.getByRole("button", { name: "Approve rule" }).click();
    expect(dispatchCommand).toHaveBeenCalledWith(
      expect.objectContaining({ command: "automation.confirmProposal" }),
    );

    await screen.getByRole("button", { name: "Revoke grant" }).click();
    expect(dispatchCommand).toHaveBeenCalledWith(
      expect.objectContaining({ command: "automation.revokeGrant" }),
    );
  });

  it("keeps ConnectedAutomationEditorModal open and shows error banner on rejected receipt", async () => {
    const { domainState, observationState } = makeState();
    const dispatchCommand = vi.fn(async (envelope: CommandEnvelope) =>
      makeRejectedReceipt(envelope.command),
    );
    const onOpenChange = vi.fn();

    await using _screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConnectedAutomationEditorModal
          open={true}
          onOpenChange={onOpenChange}
          defaultResponsibleBotId={BOT_ALPHA}
          domainState={domainState}
          observationState={observationState}
          projects={[{ id: PROJ_ONE, title: "Project One" }]}
          dispatchCommand={dispatchCommand}
        />
      </GTProvider>,
    );

    const nameField = page.getByLabelText("Name");
    await nameField.fill("Alpha nightly check");
    await page.getByRole("button", { name: "Create" }).click();

    await expect.element(page.getByTestId("automation-editor-error")).toBeVisible();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it("creates workspace file and news subscriptions and refuses an unregistered calendar", async () => {
    const { domainState, observationState } = makeState();
    const sourceCatalog: ObservationSourceCatalogEntry[] = [
      {
        kind: "builtin.schedule",
        trustTier: "host_local",
        configVersion: PositiveInt.make(1),
        supportedCoverageModes: ["latest_snapshot"],
        fields: [],
      },
      {
        kind: "builtin.workspace-files",
        trustTier: "host_local",
        configVersion: PositiveInt.make(1),
        supportedCoverageModes: ["push_stream", "latest_snapshot"],
        fields: [],
      },
      {
        kind: "external.news",
        trustTier: "external_untrusted",
        configVersion: PositiveInt.make(1),
        supportedCoverageModes: ["latest_snapshot"],
        fields: [],
      },
      {
        kind: "external.calendar",
        trustTier: "external_untrusted",
        configVersion: PositiveInt.make(1),
        supportedCoverageModes: ["latest_snapshot"],
        fields: [],
      },
      {
        kind: "external.mail",
        trustTier: "external_untrusted",
        configVersion: PositiveInt.make(1),
        supportedCoverageModes: ["latest_snapshot"],
        fields: [],
      },
    ];
    const dispatchCommand = vi.fn(async (envelope: CommandEnvelope) =>
      makeAcceptedReceipt(envelope.command),
    );

    await using _screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConnectedAutomationEditorModal
          open={true}
          onOpenChange={vi.fn()}
          defaultKind="subscription"
          domainState={domainState}
          observationState={observationState}
          projects={[{ id: PROJ_ONE, title: "Project One" }]}
          dispatchCommand={dispatchCommand}
          sourceCatalog={sourceCatalog}
        />
      </GTProvider>,
    );

    await page.getByRole("combobox", { name: "Source kind" }).click();
    await page.getByRole("option", { name: "Workspace files" }).click();
    await page.getByLabelText("Directory").fill("/notes");
    await page.getByRole("button", { name: "Create" }).click();

    const fileCall = subscriptionCreatePayload(dispatchCommand.mock.calls.at(-1)?.[0]);
    expect(fileCall).toMatchObject({
      sourceKind: "builtin.workspace-files",
      credentialScopeKey: "/notes",
      ownerKind: "user_private",
    });
    expect(JSON.parse(fileCall.targetKey)).toMatchObject({
      directory: "/notes",
      respectGitignore: true,
      debounceMs: 400,
    });
    expect(fileCall).not.toHaveProperty("schedule");
    expect(JSON.parse(fileCall.filterDigest)).toMatchObject({
      respectGitignore: true,
      debounceMs: 400,
    });

    await page.getByRole("combobox", { name: "Source kind" }).click();
    await page.getByRole("option", { name: "News" }).click();
    await page.getByLabelText("Feed URL").fill("https://Example.com/feed.xml");
    await page.getByLabelText("Keywords").fill("Mars");
    await page.getByRole("button", { name: "Create" }).click();

    const newsCall = subscriptionCreatePayload(dispatchCommand.mock.calls.at(-1)?.[0]);
    expect(newsCall).toMatchObject({
      sourceKind: "external.news",
      targetKey: "https://example.com/feed.xml",
      credentialScopeKey: "user:news",
    });
    expect(newsCall.filterDigest).toMatch(/^news:v1:[0-9a-f]{64}:/);
    expect(newsCall).not.toHaveProperty("schedule");

    const callsBeforeCalendar = dispatchCommand.mock.calls.length;
    await page.getByRole("combobox", { name: "Source kind" }).click();
    await page.getByRole("option", { name: "Calendar" }).click();
    await expect
      .element(page.getByText("Collection is not available for this source", { exact: false }))
      .toBeVisible();
    await page.getByRole("button", { name: "Create" }).click();
    await expect.element(page.getByTestId("automation-editor-error")).toBeVisible();
    expect(dispatchCommand).toHaveBeenCalledTimes(callsBeforeCalendar);

    await page.getByRole("combobox", { name: "Source kind" }).click();
    await page.getByRole("option", { name: "Email" }).click();
    await page.getByRole("button", { name: "Create" }).click();
    expect(dispatchCommand).toHaveBeenCalledTimes(callsBeforeCalendar);
  });
});

it("creates a personal Gmail observation from the selected active account and canonical filter", async () => {
  const { domainState, observationState } = makeState();
  const dispatchCommand = vi.fn(async (envelope: CommandEnvelope) =>
    makeAcceptedReceipt(envelope.command),
  );
  const stamp = { createdAt: FIXED_ISO, updatedAt: FIXED_ISO, revokedAt: null };
  await using _screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <ConnectedAutomationEditorModal
        open
        onOpenChange={vi.fn()}
        defaultKind="subscription"
        defaultProjectId={PROJ_ONE}
        domainState={domainState}
        observationState={observationState}
        projects={[{ id: PROJ_ONE, title: "Project One" }]}
        dispatchCommand={dispatchCommand}
        sourceCatalog={[
          {
            kind: "external.mail",
            trustTier: "external_untrusted",
            configVersion: PositiveInt.make(1),
            supportedCoverageModes: ["latest_snapshot", "full_catchup"],
            fields: [],
          },
        ]}
        externalAccounts={[
          {
            ...stamp,
            accountId: "test-linked-mail",
            subject: "Fixture Inbox",
            connectorKind: "google-gmail",
            credentialScopeKey: "c".repeat(64),
            status: "active",
            scopes: [GMAIL_READONLY_SCOPE],
          },
          {
            ...stamp,
            accountId: "retired-mail",
            subject: "Revoked Inbox",
            connectorKind: "google-gmail",
            credentialScopeKey: "d".repeat(64),
            status: "revoked",
            scopes: [GMAIL_READONLY_SCOPE],
          },
          {
            ...stamp,
            accountId: "calendar",
            subject: "Calendar account",
            connectorKind: "google-calendar",
            credentialScopeKey: "e".repeat(64),
            status: "active",
            scopes: ["https://www.googleapis.com/auth/calendar.readonly"],
          },
        ]}
      />
    </GTProvider>,
  );
  await expect
    .element(page.getByRole("combobox", { name: "Connected Gmail account" }))
    .toBeVisible();
  await expect
    .element(page.getByRole("combobox", { name: "Subscription scope" }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByRole("combobox", { name: "Subscription schedule" }))
    .not.toBeInTheDocument();

  await page.getByRole("button", { name: "Create" }).click();
  await expect.element(page.getByTestId("automation-editor-error")).toBeVisible();
  expect(dispatchCommand).not.toHaveBeenCalled();

  await page.getByRole("combobox", { name: "Connected Gmail account" }).click();
  await expect.element(page.getByRole("option", { name: "Revoked Inbox" })).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("option", { name: "Calendar account" }))
    .not.toBeInTheDocument();
  await page.getByRole("option", { name: "Fixture Inbox" }).click();
  await page.getByLabelText("Label ID (optional)").fill("INBOX");
  await page.getByLabelText("Sender (optional)").fill("Author@Example.invalid");
  await page.getByRole("button", { name: "Create" }).click();
  const payload = subscriptionCreatePayload(dispatchCommand.mock.calls[0]?.[0]);
  expect(payload).toMatchObject({
    sourceKind: "external.mail",
    targetKey: "gmail:test-linked-mail",
    credentialScopeKey: "c".repeat(64),
    ownerKind: "user_private",
    ownerId: "user",
    projectId: null,
  });
  expect(payload).not.toHaveProperty("schedule");
  expect(gmailConfigFromRecord(payload)).toEqual({
    accountId: "test-linked-mail",
    sender: "author@example.invalid",
    label: "INBOX",
  });
  expect(dispatchCommand.mock.calls.map(([value]) => value.command)).toEqual([
    "observation.subscription.create",
  ]);
});

it("creates an IMAP mailbox observation as Personal and does not offer revoked or OAuth accounts", async () => {
  const { domainState, observationState } = makeState();
  const dispatchCommand = vi.fn(async (envelope: CommandEnvelope) =>
    makeAcceptedReceipt(envelope.command),
  );
  const stamp = { createdAt: FIXED_ISO, updatedAt: FIXED_ISO, revokedAt: null };
  await using _screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <ConnectedAutomationEditorModal
        open
        onOpenChange={vi.fn()}
        defaultKind="subscription"
        defaultProjectId={PROJ_ONE}
        domainState={domainState}
        observationState={observationState}
        projects={[{ id: PROJ_ONE, title: "Project One" }]}
        dispatchCommand={dispatchCommand}
        sourceCatalog={[
          {
            kind: "external.mail",
            trustTier: "external_untrusted",
            configVersion: PositiveInt.make(1),
            supportedCoverageModes: ["latest_snapshot", "full_catchup"],
            fields: [],
          },
        ]}
        externalAccounts={[
          {
            ...stamp,
            accountId: "fixture-imap",
            subject: "Fixture IMAP",
            connectorKind: "standard-imap",
            credentialScopeKey: "a".repeat(64),
            status: "active",
            scopes: ["imap.readonly"],
          },
          {
            ...stamp,
            accountId: "revoked-imap",
            subject: "Revoked IMAP",
            connectorKind: "standard-imap",
            credentialScopeKey: "b".repeat(64),
            status: "revoked",
            scopes: ["imap.readonly"],
          },
          {
            ...stamp,
            accountId: "connected-gmail",
            subject: "Fixture Gmail",
            connectorKind: "google-gmail",
            credentialScopeKey: "c".repeat(64),
            status: "active",
            scopes: [GMAIL_READONLY_SCOPE],
          },
        ]}
      />
    </GTProvider>,
  );
  await page.getByRole("combobox", { name: "Mail connection" }).click();
  await page.getByRole("option", { name: "IMAP", exact: true }).click();
  await expect.element(page.getByLabelText("Mailbox", { exact: true })).toBeVisible();
  expect(page.getByLabelText("Sender (optional)").query()).toBeNull();
  expect(page.getByRole("combobox", { name: "Subscription scope" }).query()).toBeNull();
  await page.getByRole("combobox", { name: "Registered IMAP account" }).click();
  expect(page.getByRole("option", { name: "Revoked IMAP" }).query()).toBeNull();
  expect(page.getByRole("option", { name: "Fixture Gmail" }).query()).toBeNull();
  await page.getByRole("option", { name: "Fixture IMAP" }).click();
  await page.getByLabelText("Mailbox", { exact: true }).fill("Receipts");
  await page.getByRole("button", { name: "Create" }).click();
  expect(subscriptionCreatePayload(dispatchCommand.mock.calls[0]?.[0])).toMatchObject({
    sourceKind: "external.mail",
    targetKey: "imap:fixture-imap",
    filterDigest: "imap:v1:Receipts",
    credentialScopeKey: "a".repeat(64),
    ownerKind: "user_private",
    ownerId: "user",
    projectId: null,
  });
});

it("submits Google Calendar as a personal subscription using only a linked read-only account", async () => {
  const { domainState, observationState } = makeState();
  const dispatchCommand = vi.fn(async (envelope: CommandEnvelope) =>
    makeAcceptedReceipt(envelope.command),
  );
  const scope = "https://www.googleapis.com/auth/calendar.readonly";
  const stamp = { createdAt: FIXED_ISO, updatedAt: FIXED_ISO, revokedAt: null };
  await using _screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <ConnectedAutomationEditorModal
        open
        onOpenChange={vi.fn()}
        defaultKind="subscription"
        defaultProjectId={PROJ_ONE}
        domainState={domainState}
        observationState={observationState}
        projects={[{ id: PROJ_ONE, title: "Project One" }]}
        dispatchCommand={dispatchCommand}
        sourceCatalog={[
          {
            kind: "external.calendar",
            trustTier: "external_untrusted",
            configVersion: PositiveInt.make(1),
            supportedCoverageModes: ["latest_snapshot", "full_catchup"],
            fields: [
              { name: "access", valueKind: "string", required: true },
              { name: "accountId", valueKind: "string", required: false },
              { name: "calendarId", valueKind: "string", required: false },
              { name: "feedUrl", valueKind: "string", required: false },
              { name: "credential", valueKind: "string", required: false },
            ],
          },
        ]}
        externalAccounts={[
          {
            ...stamp,
            accountId: "fixture-calendar",
            subject: "Fixture Calendar",
            connectorKind: "google-calendar",
            credentialScopeKey: "a".repeat(64),
            status: "active",
            scopes: [scope],
          },
          {
            ...stamp,
            accountId: "old-calendar",
            subject: "Old Calendar",
            connectorKind: "google-calendar",
            credentialScopeKey: "b".repeat(64),
            status: "revoked",
            revokedAt: FIXED_ISO,
            scopes: [scope],
          },
          {
            ...stamp,
            accountId: "profile",
            subject: "Google Profile",
            connectorKind: "google-profile",
            credentialScopeKey: "c".repeat(64),
            status: "active",
            scopes: [scope],
          },
        ]}
      />
    </GTProvider>,
  );
  const access = page.getByLabelText("access", { exact: true });
  const account = page.getByRole("combobox", { name: "Connected Google Calendar account" });
  await access.fill("ics");
  await expect.element(account).not.toBeInTheDocument();
  await expect.element(page.getByLabelText("feedUrl")).toBeVisible();
  await expect.element(page.getByRole("combobox", { name: "Subscription scope" })).toBeVisible();

  await access.fill("google");
  await expect.element(account).toBeVisible();
  await expect.element(page.getByLabelText("credential")).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("combobox", { name: "Subscription scope" }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByRole("combobox", { name: "Subscription schedule" }))
    .not.toBeInTheDocument();
  await page.getByRole("button", { name: "Create" }).click();
  await expect.element(page.getByTestId("automation-editor-error")).toBeVisible();
  expect(dispatchCommand).not.toHaveBeenCalled();

  await account.click();
  await expect.element(page.getByRole("option", { name: "Old Calendar" })).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("option", { name: "Google Profile" }))
    .not.toBeInTheDocument();
  await page.getByRole("option", { name: "Fixture Calendar" }).click();
  await page.getByLabelText("calendarId").fill("team@example.invalid");
  await page.getByRole("button", { name: "Create" }).click();
  const payload = subscriptionCreatePayload(dispatchCommand.mock.calls[0]?.[0]);
  expect(payload).toMatchObject({
    sourceKind: "external.calendar",
    targetKey: "google:fixture-calendar/team@example.invalid",
    credentialScopeKey: "a".repeat(64),
    ownerKind: "user_private",
    ownerId: "user",
    projectId: null,
  });
  expect(payload).not.toHaveProperty("schedule");
  expect(dispatchCommand.mock.calls.map(([value]) => value.command)).toEqual([
    "observation.subscription.create",
  ]);
});

it("submits CalDAV as a personal HTTPS subscription with a reference, never a literal", async () => {
  const { domainState, observationState } = makeState();
  const dispatchCommand = vi.fn(async (envelope: CommandEnvelope) =>
    makeAcceptedReceipt(envelope.command),
  );
  const reference = "op://test-vault/test-item/password";
  await using _screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <ConnectedAutomationEditorModal
        open
        onOpenChange={vi.fn()}
        defaultKind="subscription"
        defaultProjectId={PROJ_ONE}
        domainState={domainState}
        observationState={observationState}
        projects={[{ id: PROJ_ONE, title: "Project One" }]}
        dispatchCommand={dispatchCommand}
        sourceCatalog={[
          {
            kind: "external.calendar",
            trustTier: "external_untrusted",
            configVersion: PositiveInt.make(1),
            supportedCoverageModes: ["latest_snapshot", "full_catchup"],
            fields: [
              { name: "access", valueKind: "string", required: true },
              { name: "calendarUrl", valueKind: "string", required: false },
              { name: "username", valueKind: "string", required: false },
              { name: "credential", valueKind: "string", required: false },
              { name: "feedUrl", valueKind: "string", required: false },
            ],
          },
        ]}
        secretSources={[
          {
            id: SecretProviderId.make("fixture-vault"),
            label: "Test vault",
            isReference: (text) => text === reference,
            referencePlaceholder: "op://vault/item/field",
            invalidReferenceMessage: "Use a valid fixture reference.",
          },
        ]}
      />
    </GTProvider>,
  );
  const access = page.getByLabelText("access", { exact: true });
  await expect.element(page.getByLabelText("credential", { exact: true })).not.toBeInTheDocument();
  await access.fill("caldav");
  const calendar = page.getByLabelText("CalDAV calendar URL");
  await expect.element(calendar).toBeVisible();
  await expect
    .element(page.getByRole("combobox", { name: "Subscription scope" }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByRole("combobox", { name: "Subscription schedule" }))
    .not.toBeInTheDocument();
  await expect.element(page.getByLabelText("App password reference")).not.toBeInTheDocument();

  await calendar.fill("https://Calendar.Example.Invalid.:443/calendars/me#anchor");
  await page.getByLabelText("CalDAV username").fill("fictional-user");
  const picker = page.getByRole("combobox", { name: "CalDAV secret provider" });
  await picker.click();
  await page.getByRole("option", { name: "Test vault" }).click();
  const input = page.getByLabelText("App password reference");
  await expect.element(input).toHaveAttribute("type", "password");
  await input.fill("NOT_A_REFERENCE");
  await page.getByRole("button", { name: "Create" }).click();
  await expect.element(page.getByTestId("automation-editor-error")).toBeVisible();
  expect(dispatchCommand).not.toHaveBeenCalled();

  await input.fill(reference);
  await access.fill("ics");
  await expect.element(input).not.toBeInTheDocument();
  await expect.element(page.getByLabelText("feedUrl")).toBeVisible();
  await access.fill("caldav");
  await expect.element(input).not.toBeInTheDocument();
  await picker.click();
  await page.getByRole("option", { name: "Test vault" }).click();
  await expect.element(input).toHaveValue("");

  await input.fill(reference);
  await page.getByRole("button", { name: "Create" }).click();
  const payload = subscriptionCreatePayload(dispatchCommand.mock.calls[0]?.[0]);
  expect(payload).toMatchObject({
    sourceKind: "external.calendar",
    targetKey: "https://calendar.example.invalid/calendars/me",
    ownerKind: "user_private",
    ownerId: "user",
    projectId: null,
  });
  expect(payload).not.toHaveProperty("schedule");
  const body = JSON.parse(payload.filterDigest.replace(/^registry:v1:[0-9a-f]{64}:/, ""));
  expect(JSON.parse(body.credential)).toEqual({ provider: "fixture-vault", reference });
  expect(dispatchCommand.mock.calls.map(([value]) => value.command)).toEqual([
    "observation.subscription.create",
  ]);
});

it("keeps a listener proposal bound to the selected project and requires explicit approval", async () => {
  const { domainState, observationState } = makeState();
  const listener: ObservationSubscription = {
    ...observationState.subscriptions[SUB_BOT]!,
    subscriptionId: ObservationSubscriptionId.make("selected-files"),
    projectId: PROJ_ONE,
    ownerKind: "project",
    ownerId: PROJ_ONE,
    exclusiveBotId: null,
    sourceKind: "builtin.workspace-files",
    schedule: null,
  };
  const dispatchCommand = vi.fn(async (envelope: CommandEnvelope) =>
    makeAcceptedReceipt(envelope.command),
  );
  await using _screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <ConnectedAutomationEditorModal
        open
        onOpenChange={vi.fn()}
        listener={listener}
        domainState={{
          ...domainState,
          grants: {
            selected: {
              botId: BOT_ALPHA,
              projectId: PROJ_ONE,
              status: "active",
              revision: Revision.make(1),
              createdAt: FIXED_ISO,
              updatedAt: FIXED_ISO,
            },
          },
        }}
        observationState={{
          ...observationState,
          subscriptions: { ...observationState.subscriptions, [listener.subscriptionId]: listener },
        }}
        projects={[{ id: PROJ_ONE, title: "Notes" }]}
        dispatchCommand={dispatchCommand}
      />
    </GTProvider>,
  );
  await page.getByLabelText("Name").fill("Follow the itinerary");
  await page.getByRole("button", { name: "Request approval" }).click();
  await expect.poll(() => dispatchCommand.mock.calls.length).toBe(1);
  expect(dispatchCommand.mock.calls[0]?.[0]).toMatchObject({
    command: "automation.rule.create",
    payload: {
      subscriptionId: listener.subscriptionId,
      responsibleBotId: BOT_ALPHA,
      targetProjectId: PROJ_ONE,
      grantId: null,
    },
  });
});

import { SecretProviderId } from "@exodus/contracts/access";
import { encodeRegistryConfig } from "@exodus/shared/observation/registryConfig";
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
  NewsSourceRequest,
  NewsSourceResponse,
  PublicFeedGrantRequest,
  PublicFeedGrantResponse,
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
import { useEnvironmentScope } from "~/environments/access";
import { useMatterRead } from "~/domains/work/matter/matterQueries";
import { EXODUS_VIEW_MANIFESTS } from "~/space/exodusViewManifests";
import { createSpaceStore, defaultSpaceStore, SpaceStoreContext } from "~/space/spaceStore";
import { render } from "../../../../render";
import { AutomationReportCardL1 } from "~/domains/work/automation/connected/AutomationReportCardL1";
import { ConnectedGlobalAutomations } from "~/domains/work/automation/connected/AutomationResourceView";
import { ConnectedAutomationEditorModal } from "~/domains/work/automation/connected/ConnectedAutomationEditorModal";
import { buildDefaultAutomationGrantCeiling } from "~/domains/work/automation/connected/automationProjection";

vi.mock(import("~/environments/access"), { spy: true });
vi.mock(import("~/domains/work/matter/matterQueries"), { spy: true });

const feedGrant = vi.hoisted(() =>
  vi.fn<
    (input: PublicFeedGrantRequest, signal?: AbortSignal) => Promise<PublicFeedGrantResponse>
  >(),
);

vi.mock(import("~/domains/environment/observation/observationQueries"), async (original) => ({
  ...(await original()),
  usePublicFeedGrant: () => feedGrant,
  useGmailLabelQuery: () => async (input) => ({
    ...input,
    labels: [
      ...Array.from({ length: 1001 }, (_, i) => ({ id: `Label_${i}`, name: `Mailbox ${i}` })),
      { id: "Label_other", name: "Incoming messages" },
      { id: "INBOX", name: "Incoming messages" },
    ],
  }),
  useForgeSourceQuery: () => async (request) =>
    request.kind === "prepare"
      ? {
          status: "ready" as const,
          projectId: request.projectId,
          sourceKind: request.sourceKind,
          config: { host: "github.com", repository: "org/app" },
          targetKey: "project-bound",
          credentialScopeKey: "project-scope",
          filterDigest: "verified-filter",
        }
      : { status: "invalid" as const },
  useNewsSourceQuery: () => previewNewsSource,
}));

const pageUrl = "https://example.com/articles";
const publicFeed = "https://updates.example.com/news.xml";
const storedListKey = "1".repeat(64);

async function previewNewsSource(input: NewsSourceRequest): Promise<NewsSourceResponse> {
  const news = {
    targetKey: "https://example.com/feed.xml",
    credentialScopeKey: "user:news",
    filterDigest: "from-host",
    name: "News",
    samples: ["Mars landing"],
    keywords: ["mars"],
    titleIncludes: "",
    maxItems: 7,
    pollIntervalSeconds: 1234,
    state: "matched" as const,
  };
  const list = { ...news, targetKey: pageUrl, name: "Article list" };
  if (input.kind === "stored")
    return input.subscriptionId === SUB_BOT && input.version === 2
      ? {
          status: "ready",
          candidates: [{ ...list, state: "stored", samples: [], listKey: storedListKey }],
        }
      : { status: "invalid", candidates: [] };
  if (input.feedUrl.startsWith("https://updates.example.com/"))
    return {
      status: "ready",
      candidates: [
        {
          ...news,
          targetKey: publicFeed,
          keywords: input.keywords ?? [],
          maxItems: input.maxItems ?? 20,
          pollIntervalSeconds: input.pollIntervalSeconds ?? 900,
        },
      ],
    };
  if (input.feedUrl !== pageUrl) return { status: "ready", candidates: [news] };
  if (input.listKey === storedListKey) return { status: "drift", candidates: [] };
  if (!input.examples)
    return {
      status: "no_feed",
      candidates: [],
      examples: [
        { title: "First story", url: pageUrl + "/1" },
        { title: "Second story", url: pageUrl + "/2" },
        { title: "Third story", url: pageUrl + "/3" },
      ],
    };
  if (input.examples[0] !== pageUrl + "/1" || input.examples[1] !== pageUrl + "/2")
    return { status: "ambiguous", candidates: [] };
  return {
    status: "ready",
    candidates: [{ ...list, listKey: "2".repeat(64), filterDigest: "verified-list" }],
  };
}

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const FIXED_ISO = "2026-11-30T10:00:00.000Z" as ObservationInstant;
const BOT_ALPHA = BotId.make("bot-alpha");
const CONV_MAIN = ConversationId.make("conv-alpha-main");
const PROJ_ONE = ProjectId.make("proj-one");
const SUB_BOT = ObservationSubscriptionId.make("sub-bot");
const GRANT_ALPHA = AutomationGrantId.make("grant-alpha");
const RULE_AWAITING = ObservationRuleId.make("rule-awaiting");

function makeAcceptedReceipt(envelope: CommandEnvelope) {
  const value =
    envelope.command === "observation.subscription.create"
      ? {
          subscription: {
            ...envelope.payload,
            subscriptionId:
              envelope.payload.subscriptionId ??
              ObservationSubscriptionId.make("returned-subscription"),
            exclusiveBotId: envelope.payload.exclusiveBotId ?? null,
            schedule: envelope.payload.schedule ?? null,
            nextDueAt: null,
            status: "active",
            version: EntityVersion.make(1),
            createdAt: FIXED_ISO,
            updatedAt: FIXED_ISO,
          },
        }
      : { ok: true };
  return {
    _tag: "Success" as const,
    value: {
      requestId: envelope.requestId,
      receiptId: "rcpt-ok",
      command: envelope.command,
      outcome: { kind: "success", value },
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

function makeRejectedReceipt(envelope: CommandEnvelope) {
  return {
    _tag: "Success" as const,
    value: {
      requestId: envelope.requestId,
      receiptId: "rcpt-err",
      command: envelope.command,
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
  it("links a direct feed only through its rule and keeps owner notes off the wire", async () => {
    const { domainState, observationState } = makeState();
    vi.mocked(useEnvironmentScope).mockReturnValue(true);
    vi.mocked(useMatterRead).mockImplementation((_host, input) => ({
      data:
        input?.action === "list"
          ? {
              kind: "list",
              items: (["active", "ongoing", "paused", "completed"] as const).map((status) => ({
                matterId: "id-" + status,
                status,
                version: PositiveInt.make(1),
                title: "Owner title " + status,
                questions: ["Private question"],
                outputs: [],
                updatedAt: FIXED_ISO,
              })),
            }
          : null,
      error: null,
      failure: null,
      isPending: false,
      isSuccess: true,
      dataUpdatedAt: 1,
      refresh: vi.fn(),
    }));
    const dispatch = vi.fn(async (envelope: CommandEnvelope) =>
      envelope.command === "observation.subscription.create"
        ? makeAcceptedReceipt(envelope)
        : makeRejectedReceipt(envelope),
    );
    await using _screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConnectedAutomationEditorModal
          open
          onOpenChange={vi.fn()}
          initialFeedUrl={publicFeed}
          domainState={domainState}
          observationState={observationState}
          projects={[]}
          dispatchCommand={dispatch}
          sourceCatalog={[
            {
              kind: "external.news",
              trustTier: "external_untrusted",
              configVersion: PositiveInt.make(1),
              supportedCoverageModes: ["latest_snapshot"],
              fields: [],
            },
          ]}
        />
      </GTProvider>,
    );
    await expect.element(page.getByText("Primary matter")).not.toBeInTheDocument();
    await page.getByRole("tab", { name: "Automation rule" }).click();
    await page.getByLabelText("Name").fill("News digest");
    await expect
      .element(page.getByRole("combobox", { name: "Event handling" }))
      .toHaveTextContent("Look up as needed");
    await page.getByText("No primary matter").click();
    await expect.element(page.getByText("Owner title paused")).not.toBeInTheDocument();
    await expect.element(page.getByText("Owner title completed")).not.toBeInTheDocument();
    await expect.element(page.getByText("Owner title active")).toBeVisible();
    await page.getByRole("button", { name: "Owner title ongoing" }).click();
    await page.getByRole("button", { name: "Preview feeds" }).click();
    await expect.element(page.getByText("Selected feed")).toBeVisible();
    await page.getByRole("button", { name: "Create" }).click();
    await expect.element(page.getByTestId("automation-editor-error")).toBeVisible();
    expect(dispatch.mock.calls[0]?.[0]).toMatchObject({
      command: "observation.subscription.create",
      payload: { targetKey: publicFeed },
    });
    expect(JSON.stringify(dispatch.mock.calls[0])).not.toContain("id-ongoing");
    expect(dispatch.mock.calls[1]?.[0].payload).not.toHaveProperty("action.eventHandling");
    expect(dispatch.mock.calls[1]?.[0]).toMatchObject({
      command: "automation.rule.create",
      payload: {
        subscriptionId: "returned-subscription",
        action: { subject: "News digest", matterId: "id-ongoing", params: {} },
      },
    });
    expect(JSON.stringify(dispatch.mock.calls)).not.toMatch(/Private question|Owner title/);
    vi.mocked(useMatterRead).mockRestore();
    vi.mocked(useEnvironmentScope).mockRestore();
  });

  it("requires an explicit choice when the saved matter cannot be confirmed", async () => {
    const { domainState, observationState } = makeState();
    const rule = observationState.rules[RULE_AWAITING]!;
    const dispatch = vi.fn(async (envelope: CommandEnvelope) => makeRejectedReceipt(envelope));
    await using _screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConnectedAutomationEditorModal
          open
          onOpenChange={vi.fn()}
          editingRuleId={RULE_AWAITING}
          domainState={domainState}
          observationState={{
            ...observationState,
            rules: {
              [RULE_AWAITING]: {
                ...rule,
                status: "active",
                pendingProposal: null,
                action: { ...rule.action, matterId: "previous-matter", eventHandling: "each" },
              },
            },
          }}
          projects={[]}
          dispatchCommand={dispatch}
        />
      </GTProvider>,
    );
    const save = page.getByRole("button", { name: "Save changes" });
    await expect.element(save).toBeDisabled();
    const handling = page.getByRole("combobox", { name: "Event handling" });
    await expect.element(handling).toHaveTextContent("Check each event");
    await handling.click();
    await page.getByRole("option", { name: "Check latest state" }).click();
    await page.getByText("previous-matter").click();
    await page.getByRole("button", { name: "No primary matter" }).click();
    await save.click();
    const command = dispatch.mock.calls[0]?.[0];
    expect(command?.command).toBe("automation.rule.update");
    if (command?.command === "automation.rule.update") {
      expect(command.payload.action).not.toHaveProperty("matterId");
      expect(command.payload.action?.eventHandling).toBe("latest");
      expect(command.payload.action?.subject).toBe(rule.action.subject);
    }
  });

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

  it.each(["active", "paused"] as const)(
    "reviews edits to a %s rule with its bound grant and drops stale actions",
    async (status) => {
      const { domainState, observationState } = makeState();
      const original = observationState.rules[RULE_AWAITING]!;
      const grant = observationState.automationGrants[GRANT_ALPHA]!;
      const other = AutomationGrantId.make("grant-0");
      const dispatch = vi.fn(async (command: CommandEnvelope) => makeAcceptedReceipt(command));
      const view = (version: number, proposedVersion: number) => {
        const rule: ObservationRule = {
          ...original,
          status,
          grantId: grant.grantId,
          grantRevision: grant.revision,
          version: EntityVersion.make(version),
          pendingProposal: {
            ...original.pendingProposal!,
            expectedRuleVersion: EntityVersion.make(proposedVersion),
            requestId: RequestId.make("edit-" + proposedVersion),
            proposalDigest: "digest-" + proposedVersion,
            proposedAction: { ...original.action, eventHandling: "each" },
          },
        };
        return (
          <GTProvider locale="en" translations={{ en: {} }}>
            <ConnectedGlobalAutomations
              domainState={domainState}
              observationState={{
                ...observationState,
                rules: { [RULE_AWAITING]: rule },
                automationGrants: { [other]: { ...grant, grantId: other }, [GRANT_ALPHA]: grant },
              }}
              projects={[]}
              dispatchCommand={dispatch}
            />
          </GTProvider>
        );
      };
      await using screen = await render(view(2, 2));
      const approve = page.getByRole("button", { name: "Approve rule" });
      const reject = page.getByRole("button", { name: "Reject", exact: true });
      await approve.click();
      expect(dispatch.mock.calls[0]?.[0]).toMatchObject({
        command: "automation.confirmProposal",
        expectedVersion: 2,
        payload: {
          grantId: GRANT_ALPHA,
          expectedGrantRevision: grant.revision,
          proposalRequestId: "edit-2",
          proposalDigest: "digest-2",
        },
      });
      await screen.rerender(view(3, 2));
      await expect.element(approve).not.toBeInTheDocument();
      await expect.element(reject).not.toBeInTheDocument();
      await screen.rerender(view(3, 3));
      await reject.click();
      expect(dispatch.mock.calls[1]?.[0]).toMatchObject({
        command: "automation.rejectProposal",
        expectedVersion: 3,
        payload: { proposalRequestId: "edit-3", proposalDigest: "digest-3" },
      });
      expect(dispatch).toHaveBeenCalledTimes(2);
    },
  );

  it("dispatches proposal confirmation and grant revocation from ConnectedGlobalAutomations", async () => {
    const { domainState, observationState } = makeState();
    const dispatchCommand = vi.fn(async (envelope: CommandEnvelope) =>
      makeAcceptedReceipt(envelope),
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

  it("retains the saved trigger when a rule is rejected and reconciles only its lost retry", async () => {
    const { domainState, observationState } = makeState();
    let attempts = 0;
    const dispatchCommand = vi.fn(async (envelope: CommandEnvelope) => {
      if (envelope.command !== "automation.rule.create") return makeAcceptedReceipt(envelope);
      attempts += 1;
      if (attempts === 1) return makeRejectedReceipt(envelope);
      if (attempts === 2) throw new Error("lost reply");
      const rule = {
        ...observationState.rules[RULE_AWAITING]!,
        subscriptionId: envelope.payload.subscriptionId,
      };
      return {
        ...makeAcceptedReceipt(envelope).value,
        outcome: { kind: "success", value: { rule, approvalRequired: true } },
      };
    });
    const onOpenChange = vi.fn();
    const onSaved = vi.fn();

    await using _screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConnectedAutomationEditorModal
          open={true}
          onOpenChange={onOpenChange}
          onSaved={onSaved}
          defaultResponsibleBotId={BOT_ALPHA}
          domainState={domainState}
          observationState={emptyObservationProjectionState}
          projects={[]}
          dispatchCommand={dispatchCommand}
        />
      </GTProvider>,
    );

    await page.getByLabelText("Name").fill("Alpha Morning Review");
    await page.getByLabelText("Target key").fill("alpha-morning");
    await page.getByRole("button", { name: "Create" }).click();

    const error = page.getByTestId("automation-editor-error");
    await expect.element(error).toBeVisible();
    expect(error.element().textContent).toContain(
      "Subscription saved. The automation was not created. Permission denied",
    );
    await expect.element(page.getByLabelText("Target key")).not.toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    await page.getByRole("button", { name: "Create" }).click();
    await page.getByRole("button", { name: "Retry" }).click();
    expect(dispatchCommand.mock.calls.map(([item]) => item.command)).toEqual([
      "observation.subscription.create",
      "automation.rule.create",
      "automation.rule.create",
      "automation.rule.create",
    ]);
    expect(dispatchCommand.mock.calls[2]).toEqual(dispatchCommand.mock.calls[3]);
    expect(onSaved).toHaveBeenCalledWith(
      expect.objectContaining({ value: expect.objectContaining({ approvalRequired: true }) }),
    );
  });

  it("retains the draft, expected version and pending retry through subscription refreshes", async () => {
    const { domainState, observationState } = makeState();
    const dispatchCommand = vi.fn(async (envelope: CommandEnvelope) =>
      makeRejectedReceipt(envelope),
    );
    dispatchCommand.mockRejectedValueOnce(new Error("lost reply"));
    const view = (version: number) => (
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConnectedAutomationEditorModal
          open
          onOpenChange={vi.fn()}
          editingSubscriptionId={SUB_BOT}
          domainState={domainState}
          observationState={{
            ...observationState,
            subscriptions: {
              [SUB_BOT]: {
                ...observationState.subscriptions[SUB_BOT]!,
                targetKey: "server-" + version,
                version: EntityVersion.make(version),
              },
            },
          }}
          sourceCatalog={null}
          projects={[]}
          dispatchCommand={dispatchCommand}
        />
      </GTProvider>
    );
    await using screen = await render(view(1));
    const target = page.getByLabelText("Target key");
    await target.fill("local edit");
    await screen.rerender(view(2));
    await expect.element(target).toHaveValue("local edit");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect.element(page.getByRole("button", { name: "Retry" })).toBeVisible();
    expect(dispatchCommand.mock.calls[0]?.[0]).toMatchObject({
      command: "observation.subscription.update",
      expectedVersion: 1,
      payload: { subscriptionId: SUB_BOT, targetKey: "local edit" },
    });
    await screen.rerender(view(3));
    await page.getByRole("button", { name: "Retry" }).click();
    expect(dispatchCommand.mock.calls[1]).toEqual(dispatchCommand.mock.calls[0]);
    await expect.element(target).toHaveValue("local edit");
  });

  it("creates workspace file and news subscriptions and refuses an unregistered calendar", async () => {
    feedGrant.mockReset();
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
        kind: "external.releases",
        trustTier: "external_untrusted",
        configVersion: PositiveInt.make(1),
        supportedCoverageModes: ["latest_snapshot"],
        fields: [{ name: "url", required: true, valueKind: "String" }],
      },
      {
        kind: "builtin.workspace-files",
        trustTier: "host_local",
        configVersion: PositiveInt.make(1),
        supportedCoverageModes: ["push_stream", "latest_snapshot"],
        fields: [],
      },
      {
        kind: "builtin.pull-request",
        trustTier: "external_untrusted",
        configVersion: PositiveInt.make(1),
        supportedCoverageModes: ["latest_snapshot"],
        fields: [],
      },
      {
        kind: "builtin.host-perception",
        trustTier: "host_local",
        configVersion: PositiveInt.make(1),
        supportedCoverageModes: ["latest_snapshot"],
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
      makeAcceptedReceipt(envelope),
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

    await page.getByRole("combobox", { name: "Subscription schedule" }).click();
    await page.getByRole("option", { name: "Every hour" }).click();
    await page.getByRole("combobox", { name: "Source kind" }).click();
    await page.getByRole("option", { name: "external.releases" }).click();
    await page.getByLabelText("url").fill("https://example.org/releases.json");
    await page.getByRole("button", { name: "Create" }).click();
    const releases = subscriptionCreatePayload(dispatchCommand.mock.calls.at(-1)?.[0]);
    expect(releases.sourceKind).toBe("external.releases");
    expect(releases).not.toHaveProperty("schedule");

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
    await page.getByLabelText("Website or feed URL").fill("https://Example.com/");
    await page.getByLabelText("Keywords").fill("Mars");
    await page.getByRole("button", { name: "Preview feeds" }).click();
    await expect.element(page.getByText("Mars landing")).toBeVisible();
    await expect.element(page.getByLabelText("Maximum articles")).toHaveValue(7);
    await page.getByLabelText("Title contains").fill("New");
    await expect.element(page.getByText("Mars landing")).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Preview feeds" }).click();
    await expect.element(page.getByText("Selected feed")).toBeVisible();
    await page.getByRole("button", { name: "Create" }).click();

    const newsCall = subscriptionCreatePayload(dispatchCommand.mock.calls.at(-1)?.[0]);
    expect(newsCall).toMatchObject({
      sourceKind: "external.news",
      targetKey: "https://example.com/feed.xml",
      credentialScopeKey: "user:news",
    });
    expect(newsCall.filterDigest).toBe("from-host");
    expect(newsCall).not.toHaveProperty("schedule");
    expect(feedGrant).not.toHaveBeenCalled();

    await page.getByRole("combobox", { name: "Source kind" }).click();
    await page.getByRole("option", { name: "Pull requests" }).click();
    await page.getByLabelText("Repository host").fill("github.com");
    await page.getByLabelText("Repository", { exact: true }).fill("org/app");
    await page.getByRole("button", { name: "Check project binding" }).click();
    await expect.element(page.getByText("Project binding checked.")).toBeVisible();
    await page.getByRole("button", { name: "Create" }).click();
    expect(subscriptionCreatePayload(dispatchCommand.mock.calls.at(-1)?.[0])).toMatchObject({
      sourceKind: "builtin.pull-request",
      targetKey: "project-bound",
      projectId: PROJ_ONE,
      ownerKind: "project",
      credentialScopeKey: "project-scope",
      filterDigest: "verified-filter",
    });

    await page.getByRole("combobox", { name: "Source kind" }).click();
    await page.getByRole("option", { name: "Host perception" }).click();
    await page.getByRole("combobox", { name: "Host condition" }).click();
    await page.getByRole("option", { name: "Sustained low memory" }).click();
    await page.getByLabelText("Low memory duration (seconds)").fill("40");
    await page.getByRole("button", { name: "Create" }).click();
    expect(subscriptionCreatePayload(dispatchCommand.mock.calls.at(-1)?.[0])).toMatchObject({
      sourceKind: "builtin.host-perception",
      ownerKind: "user_private",
      targetKey: "local-host",
      credentialScopeKey: "host:local",
      filterDigest: "memory:v1:2147483648:40:3221225472:30",
    });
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

it.each(["revoke", "request", "draft"])(
  "keeps Bot permission separate from preview and Main submission (%s)",
  async (action) => {
    const { domainState, observationState } = makeState();
    const beta = BotId.make("bot-beta");
    const late = Promise.withResolvers<PublicFeedGrantResponse>();
    feedGrant
      .mockReset()
      .mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce({
        status: "ready",
        botId: BOT_ALPHA,
        enabled: false,
        revision: 2,
        recent: [
          {
            receiptId: "follow-receipt",
            feedUrl: publicFeed,
            createdAt: FIXED_ISO,
            outcome: "success",
            grantRevision: PositiveInt.make(1),
          },
        ],
      })
      .mockResolvedValueOnce({ status: "ready", botId: BOT_ALPHA, enabled: true, revision: 3 })
      .mockResolvedValueOnce({ status: "conflict" })
      .mockResolvedValueOnce({ status: "ready", botId: BOT_ALPHA, enabled: true, revision: 5 })
      .mockResolvedValueOnce({ status: "ready", botId: BOT_ALPHA, enabled: false, revision: 6 });
    const dispatch = vi
      .fn(async (envelope: CommandEnvelope) => ({
        _tag: "Success",
        value: {
          command: "main.send",
          requestId: envelope.requestId,
          receiptId: "main-receipt",
          createdAt: FIXED_ISO,
          outcome: {
            kind: "success",
            value: {
              botId: BOT_ALPHA,
              conversationId: CONV_MAIN,
              bindingId: "binding",
              bindingGeneration: 1,
              projectId: null,
              threadId: "thread",
              messageId: "message",
              snapshotId: "snapshot",
              steeredTargetRunId: null,
              bindingCreated: false,
            },
          },
        },
      }))
      .mockRejectedValueOnce(new Error("lost receipt"));
    await using _screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConnectedAutomationEditorModal
          open
          onOpenChange={vi.fn()}
          initialFeedUrl={action === "draft" ? pageUrl : publicFeed}
          domainState={{
            ...domainState,
            bots: {
              ...domainState.bots,
              [beta]: { ...domainState.bots[BOT_ALPHA]!, botId: beta, name: "Beta", isMain: false },
            },
          }}
          observationState={observationState}
          projects={[]}
          dispatchCommand={dispatch}
          sourceCatalog={[
            {
              kind: "external.news",
              trustTier: "external_untrusted",
              configVersion: PositiveInt.make(1),
              supportedCoverageModes: ["latest_snapshot"],
              fields: [],
            },
          ]}
        />
      </GTProvider>,
    );
    const bots = page.getByRole("combobox", { name: "Public feed access" });
    const allow = page.getByRole("button", { name: "Allow public feed requests" });
    const revoke = page.getByRole("button", { name: "Revoke public feed access" });
    const send = page.getByRole("button", { name: "Send feed request to Main" });
    if (action === "draft") {
      await page.getByRole("button", { name: "Preview feeds" }).click();
      await page.getByRole("checkbox", { name: /First story/ }).click();
      await page.getByRole("checkbox", { name: /Second story/ }).click();
      await page.getByRole("combobox", { name: "Ask a Bot for a draft" }).click();
      await page.getByRole("option", { name: "Alpha" }).click();
      const sample = JSON.stringify({
        feedUrl: pageUrl,
        examples: [pageUrl + "/1", pageUrl + "/2"],
        titles: ["First story", "Second story"],
      });
      await expect.element(page.getByText(sample, { exact: false })).toBeVisible();
      await expect.element(send).not.toBeInTheDocument();
      expect(dispatch).not.toHaveBeenCalled();
      await page.getByRole("button", { name: "Send draft request to Main" }).click();
      const request = dispatch.mock.calls[0]?.[0];
      expect(request).toMatchObject({
        command: "main.send",
        payload: { botId: BOT_ALPHA, text: expect.stringContaining(sample) },
      });
      expect(request?.payload).not.toHaveProperty("publicFeedRequest");
      await page.getByRole("button", { name: "Retry same Main request" }).click();
      expect(dispatch.mock.calls[1]).toEqual(dispatch.mock.calls[0]);
      await expect.element(page.getByText(/Select the Bot’s reply/)).toBeVisible();
      expect(feedGrant).not.toHaveBeenCalled();
      return;
    }
    await expect.element(page.getByLabelText("Website or feed URL")).toHaveValue(publicFeed);
    await expect.element(page.getByText("Selected feed")).not.toBeInTheDocument();
    expect(feedGrant).not.toHaveBeenCalled();
    await bots.click();
    await page.getByRole("option", { name: "Beta" }).click();
    await bots.click();
    await page.getByRole("option", { name: "Alpha" }).click();
    expect(feedGrant.mock.calls[0]?.[1]?.aborted).toBe(true);
    late.resolve({ status: "ready", botId: beta, enabled: true, revision: 17 });
    await page.getByText("Recent feed requests").click();
    await expect.element(page.getByText("follow-receipt")).toBeVisible();
    await allow.click();
    expect(feedGrant.mock.calls[2]?.[0]).toEqual({
      kind: "set",
      botId: BOT_ALPHA,
      enabled: true,
      expectedRevision: 2,
    });
    await expect.element(send).not.toBeInTheDocument();
    expect(dispatch).not.toHaveBeenCalled();
    if (action === "revoke") {
      await revoke.click();
      await expect.element(page.getByText(/Permission changed/)).toBeVisible();
      await page.getByRole("button", { name: "Check permission" }).click();
      await revoke.click();
      expect(feedGrant.mock.calls[5]?.[0]).toEqual({
        kind: "set",
        botId: BOT_ALPHA,
        enabled: false,
        expectedRevision: 5,
      });
      await expect.element(allow).toBeVisible();
      expect(dispatch).not.toHaveBeenCalled();
      return;
    }
    const address = page.getByLabelText("Website or feed URL");
    const preview = page.getByRole("button", { name: "Preview feeds" });
    for (const target of [
      publicFeed + "#fragment",
      publicFeed + "?token=private",
      publicFeed + "/page",
    ]) {
      await address.fill(target);
      await preview.click();
      await expect.element(page.getByText("Selected feed")).toBeVisible();
      await expect.element(send).not.toBeInTheDocument();
    }
    await page.getByLabelText("Keywords").fill("Mars");
    await preview.click();
    await expect.element(send).not.toBeInTheDocument();
    await page.getByLabelText("Keywords").fill("");
    await preview.click();
    await expect.element(page.getByText(/incur model charges/)).toBeVisible();
    expect(dispatch).not.toHaveBeenCalled();
    await send.click();
    expect(dispatch.mock.calls[0]?.[0]).toMatchObject({
      command: "main.send",
      payload: {
        botId: BOT_ALPHA,
        text: expect.stringContaining("exodus_follow_public_feed"),
        publicFeedRequest: { feedUrl: publicFeed, grantRevision: 3 },
      },
    });
    await expect.element(page.getByText(/Request not confirmed/)).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Create" })).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Retry same Main request" }).click();
    expect(dispatch.mock.calls[1]).toEqual(dispatch.mock.calls[0]);
    await expect.element(page.getByText(/Main accepted the request/)).toBeVisible();
    await expect.element(send).not.toBeInTheDocument();
    await expect.element(revoke).toBeEnabled();
  },
);

it.each(["Create", "Save changes", "Repair"])(
  "requires two article examples, a verified list and explicit confirmation for %s",
  async (action) => {
    const editing = action !== "Create";
    const { domainState, observationState } = makeState();
    const subscription: ObservationSubscription = {
      ...observationState.subscriptions[SUB_BOT]!,
      sourceKind: "external.news",
      targetKey: pageUrl,
      credentialScopeKey: "user:news",
      filterDigest: "from-host",
      ownerKind: "user_private",
      ownerId: "user",
      exclusiveBotId: null,
      schedule: null,
      version: EntityVersion.make(2),
    };
    const dispatchCommand = vi.fn(async (envelope: CommandEnvelope) =>
      makeAcceptedReceipt(envelope),
    );
    await using _screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConnectedAutomationEditorModal
          open
          onOpenChange={vi.fn()}
          defaultKind="subscription"
          editingSubscriptionId={action === "Save changes" ? SUB_BOT : null}
          initialFeedUrl={action === "Repair" ? pageUrl : undefined}
          initialPageProposal={
            action === "Repair"
              ? { examples: [pageUrl + "/1", pageUrl + "/2"], titleIncludes: "story" }
              : undefined
          }
          domainState={domainState}
          observationState={
            editing
              ? { ...observationState, subscriptions: { [SUB_BOT]: subscription } }
              : observationState
          }
          projects={[]}
          dispatchCommand={dispatchCommand}
          sourceCatalog={[
            {
              kind: "external.news",
              trustTier: "external_untrusted",
              configVersion: PositiveInt.make(1),
              supportedCoverageModes: ["latest_snapshot"],
              fields: [],
            },
          ]}
        />
      </GTProvider>,
    );
    const address = page.getByLabelText("Website or feed URL");
    const preview = page.getByRole("button", { name: "Preview page list" });
    const save = page.getByRole("button", { name: editing ? "Save changes" : "Create" });
    const first = page.getByRole("checkbox", { name: /First story/ });
    const second = page.getByRole("checkbox", { name: /Second story/ });
    const third = page.getByRole("checkbox", { name: /Third story/ });
    if (action === "Repair") {
      await expect.element(page.getByText("Proposed page content")).toBeVisible();
      await expect.element(page.getByLabelText("Title contains")).toHaveValue("story");
      await page.getByRole("button", { name: /Repair existing subscription/ }).click();
      await expect.element(address).toHaveAttribute("readonly");
      await expect.element(page.getByLabelText("Keywords")).toHaveValue("mars");
      await expect.element(page.getByLabelText("Title contains")).toHaveValue("story");
      await expect.element(page.getByText("Selected page list")).not.toBeInTheDocument();
      await save.click();
      expect(dispatchCommand).not.toHaveBeenCalled();
    } else if (editing) {
      await expect.element(address).toHaveValue(pageUrl);
      await expect.element(address).toHaveAttribute("readonly");
      await expect
        .element(page.getByText(/Create a new subscription for a different address/))
        .toBeVisible();
      await expect.element(page.getByText("Selected page list")).toBeVisible();
      await page.getByLabelText("Title contains").fill("Mars");
      await preview.click();
      await expect.element(page.getByText(/page layout has changed/)).toBeVisible();
      await page.getByRole("button", { name: "Choose new examples" }).click();
    } else {
      await address.fill(pageUrl);
      await page.getByRole("button", { name: "Preview feeds" }).click();
      await first.click();
      await address.fill("https://example.com/another-page");
      await expect.element(first).not.toBeInTheDocument();
      await address.fill(pageUrl);
      await page.getByRole("button", { name: "Preview feeds" }).click();
      await expect.element(first).not.toBeChecked();
    }
    if (action !== "Repair") {
      await first.click();
      await expect.element(preview).toBeDisabled();
      await third.click();
      await expect.element(second).toBeDisabled();
      await preview.click();
      await expect.element(page.getByText(/match several lists/)).toBeVisible();
      await third.click();
      await second.click();
    }
    await preview.click();
    await expect.element(page.getByText("Mars landing")).toBeVisible();
    await save.click();
    await expect.element(page.getByTestId("automation-editor-error")).toBeVisible();
    await page.getByRole("button", { name: "Select page list" }).click();
    expect(dispatchCommand).not.toHaveBeenCalled();
    await save.click();
    expect(dispatchCommand.mock.calls[0]?.[0]).toMatchObject({
      command: editing ? "observation.subscription.update" : "observation.subscription.create",
      ...(editing ? { expectedVersion: 2 } : {}),
      payload: {
        ...(editing ? { subscriptionId: SUB_BOT } : { ownerKind: "user_private" }),
        targetKey: pageUrl,
        credentialScopeKey: "user:news",
        filterDigest: "verified-list",
      },
    });
  },
);

it("creates a personal Gmail observation from the selected active account and canonical filter", async () => {
  const { domainState, observationState } = makeState();
  const dispatchCommand = vi.fn(async (envelope: CommandEnvelope) => makeAcceptedReceipt(envelope));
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
            gmailGrantRevision: 4,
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
  await page.getByRole("button", { name: "Load Gmail labels" }).click();
  await page.getByRole("button", { name: "Next page" }).click();
  await page.getByRole("combobox", { name: "Gmail label" }).click();
  await expect
    .element(page.getByRole("option", { name: "Incoming messages" }))
    .not.toBeInTheDocument();
  await page.getByRole("option", { name: "Mailbox 100", exact: true }).click();
  await page.getByLabelText("Search", { exact: true }).fill("Incoming");
  await expect
    .element(page.getByRole("combobox", { name: "Gmail label" }))
    .toHaveTextContent("Mailbox 100");
  await page.getByRole("combobox", { name: "Gmail label" }).click();
  await page.getByRole("option", { name: "Incoming messages · INBOX" }).click();
  await page.getByLabelText("Search", { exact: true }).fill("");
  await expect
    .element(page.getByRole("combobox", { name: "Gmail label" }))
    .toHaveTextContent("Incoming messages · INBOX");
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
  const dispatchCommand = vi.fn(async (envelope: CommandEnvelope) => makeAcceptedReceipt(envelope));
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
  const dispatchCommand = vi.fn(async (envelope: CommandEnvelope) => makeAcceptedReceipt(envelope));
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
  const dispatchCommand = vi.fn(async (envelope: CommandEnvelope) => makeAcceptedReceipt(envelope));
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
  const dispatchCommand = vi.fn(async (envelope: CommandEnvelope) => makeAcceptedReceipt(envelope));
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

it.each([3, 4])("edits a saved release filter against catalog version %i", async (version) => {
  const { domainState, observationState } = makeState();
  const url = "https://example.org/releases.json";
  const subscription: ObservationSubscription = {
    ...observationState.subscriptions[SUB_BOT]!,
    ...encodeRegistryConfig({ url, channel: "beta" }, 3),
    sourceKind: "external.releases",
    schedule: null,
    version: EntityVersion.make(7),
  };
  const dispatchCommand = vi.fn(async (command: CommandEnvelope) => makeAcceptedReceipt(command));
  await using _screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <ConnectedAutomationEditorModal
        open
        onOpenChange={vi.fn()}
        defaultKind="subscription"
        editingSubscriptionId={SUB_BOT}
        domainState={domainState}
        observationState={{ ...observationState, subscriptions: { [SUB_BOT]: subscription } }}
        projects={[]}
        dispatchCommand={dispatchCommand}
        sourceCatalog={[
          {
            kind: subscription.sourceKind,
            trustTier: "external_untrusted",
            configVersion: PositiveInt.make(version),
            supportedCoverageModes: ["latest_snapshot"],
            fields: [
              { name: "url", required: true, valueKind: "String" },
              { name: "channel", required: true, valueKind: "String" },
            ],
          },
        ]}
      />
    </GTProvider>,
  );
  const address = page.getByLabelText("url");
  const channel = page.getByLabelText("channel");
  const save = page.getByRole("button", { name: "Save changes" });
  if (version === 3) {
    await expect.element(address).toHaveValue(url);
    await expect.element(channel).toHaveValue("beta");
  } else {
    await expect.element(page.getByText(/Re-enter them to repair/)).toBeVisible();
    await expect.element(address).toHaveValue("");
    await expect.element(channel).toHaveValue("");
    await save.click();
    expect(dispatchCommand).not.toHaveBeenCalled();
    await address.fill(url);
  }
  await channel.fill("nightly");
  await save.click();
  expect(dispatchCommand.mock.calls[0]?.[0]).toMatchObject({
    command: "observation.subscription.update",
    expectedVersion: 7,
    payload: {
      subscriptionId: SUB_BOT,
      ...encodeRegistryConfig({ url, channel: "nightly" }, version),
    },
  });
});

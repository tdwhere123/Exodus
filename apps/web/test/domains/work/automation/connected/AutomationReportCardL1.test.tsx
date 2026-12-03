import type { AutomationReportCardL1 as AutomationReportCardL1Data } from "@exodus/contracts/automation";
import type { ObservationInstant } from "@exodus/contracts/observation";
import {
  BotId,
  ConversationId,
  EntityVersion,
  ObservationRuleId,
  Revision,
  type AutomationReportId,
  type ObservationDeliveryId,
  type SourceId,
  type WorkItemId,
} from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { createRichContentRegistry } from "~/domains/conversation/rich-content/registry/richContentRegistry";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import {
  AutomationReportCardL1,
  buildAutomationReportChatReference,
  createAutomationReportL1Registration,
  registerAutomationReportL1Card,
} from "~/domains/work/automation/connected/AutomationReportCardL1";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function renderWithGT(node: ReactNode): string {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

const CONV_MAIN = ConversationId.make("conv-alpha-main");
const RULE_ONE = ObservationRuleId.make("rule-pr-triage");
const WORK_ONE = "work-99" as WorkItemId;
const FIXED_ISO = "2026-11-30T10:30:00.000Z" as ObservationInstant;

function makeReportCard(
  overrides?: Partial<AutomationReportCardL1Data>,
): AutomationReportCardL1Data {
  return {
    kind: "automation_report",
    reportId: "report-1" as AutomationReportId,
    ruleId: RULE_ONE,
    deliveryId: "delivery-1" as ObservationDeliveryId,
    workItemId: WORK_ONE,
    targetConversationId: CONV_MAIN,
    responsibleBotId: BotId.make("bot-alpha"),
    author: {
      kind: "automation",
      ruleId: RULE_ONE,
      label: "Daily PR triage",
    },
    source: {
      sourceId: "src-github-prs" as SourceId,
      revision: Revision.make(42),
    },
    deliveryStatus: "delivered",
    title: "3 pull requests waiting on review",
    summary: "Reviewed repository state and summarized open pull requests.",
    evidenceRefs: [],
    withheldReason: null,
    version: EntityVersion.make(1),
    createdAt: FIXED_ISO,
    updatedAt: FIXED_ISO,
    ...overrides,
  };
}

describe("AutomationReportCardL1", () => {
  it("attributes the card to the rule without negative self-justification copy or raw source revision fallback", () => {
    const html = renderWithGT(<AutomationReportCardL1 card={makeReportCard()} />);

    expect(html).toContain('data-slot="automation-report-dot"');
    expect(html).not.toContain('data-slot="automation-report-icon-badge"');
    expect(html).toContain("Daily PR triage");
    expect(html).toContain("3 pull requests waiting on review");
    expect(html).toContain("Inspect rule");
    expect(html).toContain("Inspect Worker run");
    expect(html).toContain("Reference in chat");
    expect(html).not.toContain("Automated report · no turn started");
    expect(html).not.toContain("src-github-prs");
    expect(html).not.toContain("r42");
    expect(html).not.toContain('data-slot="badge"');
    // Never impersonates the responsible Bot in card chrome.
    expect(html).not.toContain("bot-alpha");

    const withTriggerHtml = renderWithGT(
      <AutomationReportCardL1 card={makeReportCard()} triggerSummary="Every weekday · 09:00" />,
    );
    expect(withTriggerHtml).toContain("Every weekday · 09:00");
  });

  it("renders withheld disclosure warning cleanly without leaking body content", () => {
    const html = renderWithGT(
      <AutomationReportCardL1
        card={makeReportCard({
          deliveryStatus: "withheld_disclosure",
          workItemId: null,
          summary: "Private source summary redacted.",
          withheldReason: "Private calendar disclosure grant was revoked.",
        })}
      />,
    );

    expect(html).toContain("Disclosure withheld");
    expect(html).toContain("Private calendar disclosure grant was revoked.");
    expect(html).not.toContain("Inspect Worker run");
    expect(html).not.toContain("Private source summary redacted.");
  });

  it("registers cleanly in richContentRegistry automation_report L1 slot and builds chat reference drafts", () => {
    const card = makeReportCard();
    const interactionStore = createInteractionTargetStore({ storage: null });
    interactionStore.setExplicitTarget({ conversationId: CONV_MAIN }, "user-select");
    const registry = createRichContentRegistry();
    registerAutomationReportL1Card(registry, { interactionStore });

    const registration = registry.getL1Card("automation_report");
    expect(registration).toBeDefined();
    expect(registration?.validate?.(card)).toBe(true);
    expect(registration?.validate?.({ kind: "unknown" })).toBe(false);
    expect(createAutomationReportL1Registration().getFallbackResource?.(card)).toEqual({
      kind: "automation",
      ruleId: RULE_ONE,
    });

    const snippet = buildAutomationReportChatReference(card);
    expect(snippet).toContain("[Automation: Daily PR triage]");
    expect(snippet).toContain("3 pull requests waiting on review");

    const renderedSlot = registration?.render({ card, context: {} });
    const html = renderWithGT(<>{renderedSlot}</>);
    expect(html).toContain('data-slot="automation-report-dot"');
    expect(html).not.toContain('data-slot="automation-report-icon-badge"');
    expect(html).toContain("Daily PR triage");
    expect(html).not.toContain("Automated report · no turn started");
  });
});

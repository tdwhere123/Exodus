import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { AutomationEditorModal } from "~/domains/work/automation/AutomationEditorModal";
import { AutomationRow } from "~/domains/work/automation/AutomationRow";
import {
  BotAutomationsSection,
  buildAutomationSetupDraft,
} from "~/domains/work/automation/BotAutomationsSection";
import { GlobalAutomationsList } from "~/domains/work/automation/GlobalAutomationsList";
import {
  type AutomationRuleSummary,
  filterAutomationsForBot,
  partitionGlobalAutomations,
} from "~/domains/work/automation/automationTypes";

initializeGT({
  defaultLocale: "en",
  locales: ["en"],
  loadTranslations: async () => ({}),
});

// Render the portal's contents for server-side assertions.
vi.mock("~/ui/overlays/dialog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/ui/overlays/dialog")>()),
  DialogPopup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

function renderEn(node: ReactNode) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

const sampleRules: ReadonlyArray<AutomationRuleSummary> = [
  {
    id: "rule-morning",
    title: "Morning digest",
    kind: "rule",
    responsibleBotId: "bot-lin",
    responsibleBotName: "Lin",
    scheduleSummary: "Weekdays · 09:00",
    enabled: true,
    lastRunStatus: "succeeded",
    lastRunLabel: "2h ago",
  },
  {
    id: "rule-release",
    title: "Draft release notes",
    kind: "rule",
    responsibleBotId: "bot-lin",
    responsibleBotName: "Lin",
    scheduleSummary: "On tag push",
    enabled: true,
    lastRunStatus: "failed",
    lastRunLabel: "Failed · 14m ago",
    pendingApprovalId: "appr-42",
  },
  {
    id: "rule-other-bot",
    title: "Weekly reading wrap",
    kind: "rule",
    responsibleBotId: "bot-mira",
    responsibleBotName: "Mira",
    scheduleSummary: "Sundays · 20:00",
    enabled: false,
    lastRunStatus: "unknown",
  },
  {
    id: "rule-deterministic",
    title: "Archive stale branches",
    kind: "rule",
    responsibleBotId: null,
    scheduleSummary: "Monthly · 1st 03:00",
    enabled: true,
    lastRunStatus: "never",
  },
  {
    id: "sub-github",
    title: "GitHub mentions",
    kind: "subscription",
    responsibleBotId: null,
    scheduleSummary: "Polling · every 5m",
    enabled: true,
    lastRunStatus: "running",
  },
];

describe("automation domain partitioning", () => {
  it("filters automations strictly by responsibleBotId", () => {
    const linRules = filterAutomationsForBot(sampleRules, "bot-lin");
    expect(linRules.map((rule) => rule.id)).toEqual(["rule-morning", "rule-release"]);
    expect(filterAutomationsForBot(sampleRules, "bot-unknown")).toEqual([]);
  });

  it("partitions global rules into bot-owned, deterministic, and observation subscriptions", () => {
    const groups = partitionGlobalAutomations(sampleRules);
    expect(groups.botOwned.map((rule) => rule.id)).toEqual([
      "rule-morning",
      "rule-release",
      "rule-other-bot",
    ]);
    expect(groups.deterministic.map((rule) => rule.id)).toEqual(["rule-deterministic"]);
    expect(groups.subscriptions.map((rule) => rule.id)).toEqual(["sub-github"]);
  });
});

describe("automation editor", () => {
  const props = {
    open: true,
    bots: [{ id: "bot-mira", name: "Mira" }],
    onSubmit: vi.fn(),
    onOpenChange: vi.fn(),
  };

  it("opens a named Bot's rule with its owner selected and requires a name", () => {
    const html = renderEn(<AutomationEditorModal {...props} initialResponsibleBotId="bot-mira" />);
    expect(html).toContain(">Mira<");
    expect(html).toContain("Weekdays · 09:00");
    expect(html).toContain("Quiet activity");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Create<\/button>/);
    expect(html).not.toContain("<select");
  });

  it("offers deterministic rules without any Bots", () => {
    expect(renderEn(<AutomationEditorModal {...props} bots={[]} />)).toContain(
      "No responsible Bot (deterministic)",
    );
  });

  it("opens a subscription with an event trigger and omits rule-only controls", () => {
    const html = renderEn(
      <AutomationEditorModal
        {...props}
        initialKind="subscription"
        initialResponsibleBotId="bot-mira"
      />,
    );
    expect(html).toContain("PR review watch");
    expect(html).toContain("On PR &amp; Issue updates");
    expect(html).not.toContain("Responsible Bot");
    expect(html).not.toContain("Report in chat");
  });
});

describe("AutomationRow", () => {
  it("offers review only with a handler and keeps the switch name stable on pause and resume", () => {
    const rule = sampleRules[1]!;
    const enabled = renderEn(<AutomationRow onToggleEnabled={() => {}} rule={rule} />);
    const paused = renderEn(
      <AutomationRow onToggleEnabled={() => {}} rule={{ ...rule, enabled: false }} />,
    );
    expect(enabled).not.toContain('data-slot="automation-review-action"');
    expect(enabled).toContain('aria-label="Enable Draft release notes"');
    expect(paused).toContain('aria-label="Enable Draft release notes"');
    expect(enabled).toContain('aria-checked="true"');
    expect(paused).toContain('aria-checked="false"');
  });

  it("renders title, cadence, last-run status, optional Review action, and switch", () => {
    const withApproval = renderEn(
      <AutomationRow
        onReviewApproval={() => {}}
        onToggleEnabled={() => {}}
        rule={sampleRules[1]!}
      />,
    );
    expect(withApproval).toContain('data-slot="automation-row"');
    expect(withApproval).toContain("Draft release notes");
    expect(withApproval).toContain("On tag push");
    expect(withApproval).toContain('data-status="failed"');
    expect(withApproval).toContain("Failed · 14m ago");
    expect(withApproval).toContain('data-slot="automation-review-action"');
    expect(withApproval).toContain(">Review</button>");
    expect(withApproval).toContain('role="switch"');
    expect(withApproval).not.toContain(" title=");

    const withoutApproval = renderEn(
      <AutomationRow onToggleEnabled={() => {}} rule={sampleRules[2]!} />,
    );
    expect(withoutApproval).not.toContain('data-slot="automation-review-action"');
    expect(withoutApproval).toContain('data-status="unknown"');
    expect(withoutApproval).toContain(">—</span>");
  });
});

describe("BotAutomationsSection", () => {
  it("filters to one bot, shows Automations · N count, and exposes draft-only setup footer", () => {
    const collapsed = renderEn(
      <BotAutomationsSection
        botId="bot-lin"
        botName="Lin"
        onCreateAutomation={() => {}}
        onDraftSetupPrompt={() => {}}
        onReviewApproval={() => {}}
        onToggleEnabled={() => {}}
        rules={sampleRules}
      />,
    );
    expect(collapsed).toContain("Automations");
    expect(collapsed).toContain("· 2");
    expect(collapsed).toContain('data-slot="bot-automations-pending-dot"');
    expect(collapsed).not.toContain("Weekly reading wrap");

    const expanded = renderEn(
      <BotAutomationsSection
        botId="bot-lin"
        botName="Lin"
        defaultExpanded
        onCreateAutomation={() => {}}
        onDraftSetupPrompt={() => {}}
        onReviewApproval={() => {}}
        onToggleEnabled={() => {}}
        rules={sampleRules}
      />,
    );
    expect(expanded).toContain('aria-expanded="true"');
    expect(expanded).toContain("Morning digest");
    expect(expanded).toContain("Draft release notes");
    expect(expanded).not.toContain("Weekly reading wrap");
    expect(expanded).not.toContain("Archive stale branches");
    expect(expanded).toContain("New");
    expect(expanded).toContain("Ask Lin to set up");
    expect(buildAutomationSetupDraft("Lin")).toContain("Lin");
  });

  it("renders calm empty, loading, and error states", () => {
    const empty = renderEn(
      <BotAutomationsSection
        botId="bot-empty"
        botName="Sora"
        defaultExpanded
        rules={sampleRules}
      />,
    );
    expect(empty).toContain("· 0");
    expect(empty).toContain("No automations yet");

    const loading = renderEn(
      <BotAutomationsSection
        botId="bot-lin"
        botName="Lin"
        defaultExpanded
        rules={sampleRules}
        status="loading"
      />,
    );
    expect(loading).toContain('data-slot="skeleton"');
    expect(loading).not.toContain('data-slot="bot-automations-count"');

    const error = renderEn(
      <BotAutomationsSection
        botId="bot-lin"
        botName="Lin"
        defaultExpanded
        errorMessage="Rule store unavailable"
        onRetry={() => {}}
        rules={[]}
        status="error"
      />,
    );
    expect(error).toContain("Rule store unavailable");
    expect(error).toContain("Retry");
  });
});

describe("GlobalAutomationsList", () => {
  it("groups bot automations, deterministic rules, and observation subscriptions with InsetGroup rows", () => {
    const html = renderEn(
      <GlobalAutomationsList
        onCreateRule={() => {}}
        onCreateSubscription={() => {}}
        onInspectRule={() => {}}
        onReviewApproval={() => {}}
        onToggleEnabled={() => {}}
        rules={sampleRules}
      />,
    );
    expect(html.match(/data-slot="form-section"/gu)).toHaveLength(3);
    expect(html.match(/data-slot="inset-group"/gu)).toHaveLength(3);
    expect(html.match(/data-slot="form-row"/gu)).toHaveLength(5);
    expect(html).toContain("Bot automations");
    expect(html).toContain("Deterministic rules");
    expect(html).toContain("Observation subscriptions");
    expect(html).toContain("Morning digest");
    expect(html).toContain("· Lin");
    expect(html).toContain("Archive stale branches");
    expect(html).toContain("GitHub mentions");
    expect(html).not.toContain(" title=");
  });

  it("renders loading and error states cleanly", () => {
    const loading = renderEn(<GlobalAutomationsList rules={[]} status="loading" />);
    expect(loading).toContain('data-status="loading"');
    expect(loading).toContain('data-slot="skeleton"');

    const error = renderEn(
      <GlobalAutomationsList
        errorMessage="Sync timed out"
        onRetry={() => {}}
        rules={[]}
        status="error"
      />,
    );
    expect(error).toContain('data-status="error"');
    expect(error).toContain("Sync timed out");
    expect(error).toContain("Retry");
  });
});

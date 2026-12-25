import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { CompanionCard } from "~/domains/relations/companion/CompanionCard";
import {
  resolveRoomMemberMenuCapabilities,
  RoomCompanionCard,
} from "~/domains/relations/companion/RoomCompanionCard";
import { ContextRing, formatExactTokenCount } from "~/domains/relations/companion/ContextRing";
import {
  type CompanionBotModel,
  resolveContextUsageMetrics,
} from "~/domains/relations/companion/companionTypes";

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

const sampleBot: CompanionBotModel = {
  id: "bot-lin",
  displayName: "Lin",
  statusSubtitle: "Personal coding partner",
  portraitSrc: "/avatars/lin-headshot.webp",
  contextUsage: { usedTokens: 42_000, limitTokens: 200_000 },
  project: { id: "proj-exodus", name: "Exodus" },
  runningWorkers: [
    { id: "worker-1", title: "Audit token contrast", elapsedLabel: "2m 14s", state: "running" },
  ],
  skills: [
    { id: "skill-ui", name: "Visual QA", summary: "Screenshot audit" },
    { id: "skill-git", name: "Git craft", enabled: false },
  ],
  persona: {
    summary: "Direct, concise collaborator who verifies before claiming.",
  },
};

describe("ContextRing and context metrics", () => {
  it("treats null, partial, zero-limit, or non-finite usage as unknown rather than 0%", () => {
    expect(resolveContextUsageMetrics(null)).toMatchObject({
      known: false,
      percent: null,
      tone: "unknown",
    });
    expect(resolveContextUsageMetrics(undefined)).toMatchObject({ known: false, tone: "unknown" });
    expect(resolveContextUsageMetrics({ usedTokens: null, limitTokens: 200_000 })).toMatchObject({
      known: false,
      tone: "unknown",
    });
    expect(resolveContextUsageMetrics({ usedTokens: 12_000, limitTokens: null })).toMatchObject({
      known: false,
      tone: "unknown",
    });
    expect(resolveContextUsageMetrics({ usedTokens: 0, limitTokens: 0 })).toMatchObject({
      known: false,
      tone: "unknown",
    });
    expect(resolveContextUsageMetrics({ usedTokens: -10, limitTokens: 1000 })).toMatchObject({
      known: false,
      tone: "unknown",
    });
  });

  it("computes calm, elevated, and critical tones from valid usage", () => {
    expect(resolveContextUsageMetrics({ usedTokens: 42_000, limitTokens: 200_000 })).toEqual({
      known: true,
      ratio: 0.21,
      percent: 21,
      usedTokens: 42_000,
      limitTokens: 200_000,
      tone: "calm",
    });
    expect(resolveContextUsageMetrics({ usedTokens: 168_000, limitTokens: 200_000 })).toMatchObject(
      {
        known: true,
        percent: 84,
        tone: "elevated",
      },
    );
    expect(resolveContextUsageMetrics({ usedTokens: 210_000, limitTokens: 200_000 })).toMatchObject(
      {
        known: true,
        ratio: 1,
        percent: 100,
        tone: "critical",
      },
    );
    expect(formatExactTokenCount(42_120)).toBe("42,120");
  });

  it("renders a quiet neutral ring and em dash when usage is unknown", () => {
    const html = renderEn(<ContextRing usage={null} />);
    expect(html).toContain('data-slot="context-ring"');
    expect(html).toContain('data-known="false"');
    expect(html).toContain('data-tone="unknown"');
    expect(html).toContain('data-slot="context-ring-label">—</span>');
    expect(html).not.toContain(">0%<");
    expect(html).not.toContain('data-slot="context-ring-arc"');
    expect(html).not.toContain("<button");
    expect(html).not.toContain(" title=");
  });

  it("renders a progress arc and tabular percentage when usage is known", () => {
    const html = renderEn(<ContextRing usage={{ usedTokens: 42_000, limitTokens: 200_000 }} />);
    expect(html).toContain('data-known="true"');
    expect(html).toContain('data-tone="calm"');
    expect(html).toContain('data-slot="context-ring-arc"');
    expect(html).toContain('data-slot="context-ring-label">21%</span>');
  });
});

describe("CompanionCard", () => {
  it("does not call a pending or failed Skills catalog empty", () => {
    const renderSkills = (skillsStatus: CompanionBotModel["skillsStatus"]) =>
      renderEn(
        <CompanionCard bot={{ ...sampleBot, skills: [], skillsStatus }} defaultSkillsExpanded />,
      );
    const loading = renderSkills("loading");
    const failed = renderSkills("unavailable");
    const stale = renderSkills("stale");
    expect(loading).toContain("Loading skills…");
    expect(failed).toContain("Skills unavailable");
    expect(stale).toContain("Skill catalog is stale and refreshing.");
    for (const markup of [loading, failed, stale])
      expect(markup).not.toContain("No skills attached");
    expect(renderSkills("ready")).toContain("No skills attached");
  });

  it("keeps idle configuration out of the reading surface and preserves worker actions", () => {
    const html = renderEn(
      <CompanionCard
        bot={{ ...sampleBot, recentWork: [{ id: "worker-2", title: "Reviewed outline" }] }}
        activeAutomations={[{ id: "rule-1", title: "Morning digest" }]}
        onManageBot={() => {}}
        onOpenWorker={() => {}}
        automationsSlot={<div>Automations · 0</div>}
      />,
    );
    expect(html).toContain('data-slot="companion-identity"');
    expect(html).toContain('src="/avatars/lin-headshot.webp"');
    expect(html).toContain("Audit token contrast");
    expect(html).toContain("Reviewed outline");
    expect(html).toContain("Morning digest");
    expect(html).toMatch(/<button[^>]*data-slot="companion-worker-row"/u);
    expect(html).not.toContain('data-slot="companion-overflow-trigger"');
    for (const text of [
      "Automations · 0",
      "Direct, concise",
      "Visual QA",
      "Bind project",

      "companion-model-row",
      "companion-persona-row",
    ])
      expect(html).not.toContain(text);
  });
  it("sets the name on its own line and keeps real context and actions", () => {
    const html = renderEn(
      <CompanionCard
        bot={{ ...sampleBot, displayName: "Lin · Reading partner" }}
        onOpenPersona={() => {}}
      />,
    );
    expect(html).toContain("<strong>Lin</strong>");
    expect(html).toContain("Reading partner");
    expect(html).not.toContain("Default model");
    expect(html).toContain("Exodus");
    expect(html).toContain("Long-Term Agreements");
    expect(html).toContain('aria-label="Context usage 21 percent, 42,000 of 200,000 tokens"');
  });
  it("surfaces automation decisions and actionable readiness without making static workers clickable", () => {
    const html = renderEn(
      <CompanionCard
        bot={{ ...sampleBot, modelIssue: true, statusSubtitle: "Model unavailable" }}
        onManageBot={() => {}}
        automationAttention
        automationsSlot={<div>Review approval</div>}
      />,
    );
    expect(html).toContain("Review approval");
    expect(html).toContain("Model unavailable");
    expect(html).toContain("Choose model");
    expect(html).not.toMatch(/<button[^>]*data-slot="companion-worker-row"/u);
  });
  it("keeps the monogram fallback and omits idle rows", () => {
    const { portraitSrc: _src, ...bot } = sampleBot;
    const html = renderEn(
      <CompanionCard modelInComposer bot={{ ...bot, project: null, runningWorkers: [] }} />,
    );
    expect(html).not.toContain('data-slot="companion-actions"');
    expect(html).toContain('data-slot="portrait-stage-fallback"');
    expect(html).not.toContain('data-slot="companion-workers-section"');
    expect(html).not.toContain('data-slot="companion-overflow-trigger"');
  });

  it("expands attached skills when requested and renders loading, empty, and error states", () => {
    const expanded = renderEn(<CompanionCard bot={sampleBot} defaultSkillsExpanded />);
    expect(expanded).toContain('aria-expanded="true"');
    expect(expanded).toContain("Visual QA");
    expect(expanded).toContain("Git craft");

    const loading = renderEn(<CompanionCard bot={null} status="loading" />);
    expect(loading).toContain('data-status="loading"');
    expect(loading).toContain('data-slot="skeleton"');

    const empty = renderEn(<CompanionCard bot={null} status="empty" />);
    expect(empty).toContain('data-status="empty"');
    expect(empty).toContain("No companion selected");

    const error = renderEn(
      <CompanionCard
        bot={null}
        errorMessage="Daemon unreachable"
        onRetry={() => {}}
        status="error"
      />,
    );
    expect(error).toContain('data-status="error"');
    expect(error).toContain("Daemon unreachable");
    expect(error).toContain("Retry");
  });
});

describe("Companion actions and Worker identity", () => {
  it("puts configuration in the header and displays the isolated copy beside the Worker's responsible Bot", () => {
    const html = renderEn(
      <CompanionCard
        bot={{
          ...sampleBot,
          runningWorkers: [
            {
              id: "sort",
              title: "Sort entries",
              state: "running",
              elapsedLabel: "2m",
              workCopyLabel: "Isolated copy · feat/sort",
            },
          ],
        }}
        onManageBot={() => {}}
      />,
    );
    expect(html).toContain('data-slot="companion-configure-btn"');
    expect(html).toContain('aria-label="Configure Lin"');
    expect(html).not.toContain(">Configure<");
    expect(html).not.toContain('data-slot="companion-overflow-trigger"');
    expect(html).toContain('data-slot="worker-avatar"');
    expect(html).toContain('aria-description="Dispatched by Lin"');
    expect(html).not.toMatch(/data-slot="worker-avatar"[^>]*>.*?<img/u);
    expect(html).toContain("Isolated copy · feat/sort");
  });
  it("identifies the coordinator, targets stop only at running members and badges Workers with their dispatcher", () => {
    const html = renderEn(
      <RoomCompanionCard
        room={{
          id: "study",
          displayName: "Study",
          coordinatorId: "lin",
          project: null,
          members: [
            { id: "lin", displayName: "Lin", state: "paused" },
            { id: "ada", displayName: "Ada", state: "running", portraitSrc: "/ada.webp" },
          ],
          runningWorkers: [
            {
              id: "sort",
              responsibleBotId: "ada",
              title: "Sort entries",
              elapsedLabel: "2m",
              state: "running",
            },
          ],
        }}
        onStopMember={() => {}}
        onManageRoom={() => {}}
      />,
    );
    expect(html).toContain('aria-label="Configure Room"');
    expect(html).toContain("Lin replies by default");
    expect(html).toContain("2 members");
    expect(html).toContain("No project mounted");
    expect(html).toContain('aria-label="Coordinator"');
    expect(html).toContain('aria-label="Stop Ada"');
    expect(html).not.toContain('aria-label="Stop Lin"');
    expect(html).toContain('aria-description="Dispatched by Ada"');
    expect(html).not.toContain('data-slot="room-add-member-trigger"');
    expect(html).not.toContain('data-slot="room-member-menu-trigger"');
  });

  it("renders the + Add member trigger and member action triggers when management callbacks are provided", () => {
    expect(
      resolveRoomMemberMenuCapabilities({
        isCoordinator: true,
        memberCount: 2,
        hasSetCoordinator: true,
        hasConfigureMember: true,
        hasRemoveMember: true,
      }),
    ).toEqual({
      coordinatorAction: "clear",
      canConfigure: true,
      canRemove: true,
      hasAnyAction: true,
    });
    expect(
      resolveRoomMemberMenuCapabilities({
        isCoordinator: false,
        memberCount: 1,
        hasSetCoordinator: true,
        hasConfigureMember: false,
        hasRemoveMember: true,
      }),
    ).toEqual({
      coordinatorAction: "set",
      canConfigure: false,
      canRemove: false,
      hasAnyAction: true,
    });

    const html = renderEn(
      <RoomCompanionCard
        room={{
          id: "study",
          displayName: "Study",
          coordinatorId: "lin",
          project: null,
          members: [
            { id: "lin", displayName: "Lin", state: "idle" },
            { id: "ada", displayName: "Ada", state: "running", portraitSrc: "/ada.webp" },
          ],
          runningWorkers: [],
        }}
        availableBots={[{ id: "ren", displayName: "Ren", portraitSrc: "/ren.webp" }]}
        onAddMember={() => {}}
        onSetCoordinator={() => {}}
        onConfigureMember={() => {}}
        onRemoveMember={() => {}}
      />,
    );
    expect(html).toContain('data-slot="room-add-member-trigger"');
    expect(html).toContain('aria-label="Add member"');
    expect(html).toContain('aria-label="Member actions for Lin"');
    expect(html).toContain('aria-label="Member actions for Ada"');
  });
});

it("keeps model configuration behind the gear without duplicating the Composer", () => {
  const html = renderEn(<CompanionCard bot={sampleBot} modelInComposer onManageBot={() => {}} />);
  expect(html).not.toContain('data-slot="companion-model-row"');
  expect(html).toContain('data-slot="companion-configure-btn"');
  expect(html).not.toContain("Default model");
  expect(html).not.toContain('data-slot="companion-overflow-trigger"');
  expect(html).toContain('data-slot="companion-project-row"');
  expect(html).toContain("Audit token contrast");
});

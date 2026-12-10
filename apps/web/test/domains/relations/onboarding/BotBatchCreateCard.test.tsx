import { RetryFailedBotBatchCommand, type BotBatchCreateResultCard } from "@exodus/contracts/bot";
import {
  BotId,
  EntityVersion,
  EnvironmentId,
  RequestId,
} from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

const mockedState = vi.hoisted(() => ({
  environmentId: null as EnvironmentId | null,
  dispatch: vi.fn(),
}));

vi.mock("~/environments/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/environments/environments")>()),
  usePrimaryEnvironmentId: () => mockedState.environmentId,
}));

vi.mock("~/environments/exodus", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/environments/exodus")>();
  return {
    ...actual,
    useExodusDispatchCommand: () => mockedState.dispatch,
  };
});

import {
  BotBatchCreateCard,
  buildRetryFailedBatchEnvelope,
  ConnectedBotBatchCreateCard,
} from "~/domains/relations/onboarding/BotBatchCreateCard";

initializeGT({
  defaultLocale: "en",
  locales: ["en"],
  loadTranslations: async () => ({}),
});

const T0 = "2026-11-30T00:00:00.000Z";
const ALPHA_BOT_ID = BotId.make("bot-alpha");
const GAMMA_BOT_ID = BotId.make("bot-gamma");
const BATCH_ID = RequestId.make("batch-create-1");

function render(node: ReactNode) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

function makeBot(botId: BotId, name: string, avatar: string) {
  return {
    botId,
    name,
    avatar,
    identityColor: "sage",
    defaultModel: null,
    lifecycle: "active" as const,
    deletionBarrierAt: null,
    isMain: false,
    version: EntityVersion.make(1),
    createdAt: T0,
    updatedAt: T0,
  };
}

const partialFailureCard: BotBatchCreateResultCard = {
  kind: "bot_batch_create_result",
  batchRequestId: BATCH_ID,
  status: "partial_failure",
  canRetryFailed: true,
  succeededCount: 2,
  failedCount: 1,
  items: [
    {
      itemKey: "alpha",
      name: "Alpha",
      status: "succeeded",
      botId: ALPHA_BOT_ID,
      bot: makeBot(ALPHA_BOT_ID, "Alpha", "ada"),
      reusedExisting: false,
    },
    {
      itemKey: "beta",
      name: "Beta",
      status: "failed",
      error: {
        code: "invalid_input",
        message: "Bot name must not be empty.",
      },
    },
    {
      itemKey: "gamma",
      name: "Gamma",
      status: "succeeded",
      botId: GAMMA_BOT_ID,
      bot: makeBot(GAMMA_BOT_ID, "Gamma", "ren"),
      reusedExisting: true,
    },
  ],
};

const allSucceededCard: BotBatchCreateResultCard = {
  kind: "bot_batch_create_result",
  batchRequestId: RequestId.make("batch-create-ok"),
  status: "succeeded",
  canRetryFailed: false,
  succeededCount: 1,
  failedCount: 0,
  items: [
    {
      itemKey: "alpha",
      name: "Alpha",
      status: "succeeded",
      botId: ALPHA_BOT_ID,
      bot: makeBot(ALPHA_BOT_ID, "Alpha", "ada"),
      reusedExisting: false,
    },
  ],
};

describe("BotBatchCreateCard", () => {
  it("displays succeeded and failed items separately with counts, status badge, and concrete failure reason", () => {
    const html = render(
      <BotBatchCreateCard card={partialFailureCard} onOpenBot={vi.fn()} onRetryFailed={vi.fn()} />,
    );

    expect(html).toContain('data-slot="batch-create-card"');
    expect(html).not.toContain('data-slot="batch-create-icon-badge"');
    expect(html).toContain('data-slot="batch-create-status-dot"');
    expect(html).toContain('data-status="partial_failure"');
    expect(html).toContain("2 succeeded · 1 failed");
    expect(html).toContain("Partial failure");
    expect(html).toContain("Created (2)");
    expect(html).toContain("Failed (1)");
    expect(html).toContain("Alpha");
    expect(html).toContain("Gamma");
    expect(html).toContain("Existing");
    expect(html).toContain(">Open</button>");
    expect(html).toContain("Beta");
    expect(html).toContain("Bot name must not be empty.");
    expect(html).toContain("Retry failed items");
    expect(html).not.toContain(" title=");
  });

  it("hides the retry button when all items succeeded or when canRetryFailed is false", () => {
    const succeededHtml = render(
      <BotBatchCreateCard card={allSucceededCard} onRetryFailed={vi.fn()} />,
    );
    expect(succeededHtml).toContain('data-status="succeeded"');
    expect(succeededHtml).toContain("Succeeded");
    expect(succeededHtml).toContain("1 succeeded · 0 failed");
    expect(succeededHtml).not.toContain("Failed (");
    expect(succeededHtml).not.toContain("Retry failed items");

    const nonRetryableHtml = render(
      <BotBatchCreateCard
        card={{ ...partialFailureCard, canRetryFailed: false }}
        onRetryFailed={vi.fn()}
      />,
    );
    expect(nonRetryableHtml).not.toContain("Retry failed items");
  });

  it("renders retrying and inline error states cleanly", () => {
    const retryingHtml = render(
      <BotBatchCreateCard
        card={partialFailureCard}
        retrying
        error="Host request timed out"
        onRetryFailed={vi.fn()}
      />,
    );

    expect(retryingHtml).toContain('aria-busy="true"');
    expect(retryingHtml).toContain('role="alert"');
    expect(retryingHtml).toContain("Host request timed out");
    expect(retryingHtml).toContain("Retrying failed items…");
    expect(retryingHtml).toMatch(/<button[^>]*disabled=""[^>]*>.*Retrying failed items…/);
  });

  it("builds a retry envelope targeting ONLY failed items and never duplicating succeeded Bots", () => {
    const defaultEnvelope = buildRetryFailedBatchEnvelope(partialFailureCard, "req-retry-default");
    expect(defaultEnvelope.command).toBe(RetryFailedBotBatchCommand);
    expect(defaultEnvelope.requestId).toBe("req-retry-default");
    expect(defaultEnvelope.payload).toEqual({ batchRequestId: BATCH_ID });
    expect("items" in defaultEnvelope.payload).toBe(false);

    const filteredOverridesEnvelope = buildRetryFailedBatchEnvelope(
      partialFailureCard,
      "req-retry-filtered",
      [
        { itemKey: "alpha", name: "Alpha", identityColor: "sage" },
        { itemKey: "beta", name: "Beta", identityColor: "blue" },
        { itemKey: "gamma", name: "Gamma", identityColor: "slate" },
      ],
    );
    expect(filteredOverridesEnvelope.command).toBe(RetryFailedBotBatchCommand);
    expect(filteredOverridesEnvelope.payload).toEqual({
      batchRequestId: BATCH_ID,
      items: [{ itemKey: "beta", name: "Beta", identityColor: "blue" }],
    });

    const succeededOnlyOverridesEnvelope = buildRetryFailedBatchEnvelope(
      partialFailureCard,
      "req-retry-no-dup",
      [{ itemKey: "alpha", name: "Alpha", identityColor: "sage" }],
    );
    expect(succeededOnlyOverridesEnvelope.payload).toEqual({ batchRequestId: BATCH_ID });
  });

  it("renders ConnectedBotBatchCreateCard with wired dispatch context", () => {
    mockedState.environmentId = EnvironmentId.make("env-local");
    const html = render(
      <ConnectedBotBatchCreateCard card={partialFailureCard} onOpenBot={vi.fn()} />,
    );
    expect(html).toContain("Retry failed items");
    expect(html).toContain("Alpha");
    expect(html).toContain("Beta");
  });
});

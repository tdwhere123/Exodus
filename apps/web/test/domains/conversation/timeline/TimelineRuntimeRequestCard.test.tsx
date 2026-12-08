import type { OrchestrationV2RuntimeRequest } from "@exodus/contracts/execution";
import { RuntimeRequestId } from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vite-plus/test";

import {
  mergeRuntimeRequestStatus,
  TimelineRuntimeRequestCard,
} from "~/domains/conversation/timeline/TimelineRuntimeRequestCard";
import { RuntimeUserInputForm } from "~/domains/conversation/timeline/requests/RuntimeUserInputForm";
import { RuntimeUserInputForm as LegacyRuntimeUserInputForm } from "~/domains/conversation/timeline/requests/TimelineUserInputBody";

import { firstBinding, timelineItem, turnItemBase } from "./timeline.test-fixtures";

beforeAll(async () => {
  await initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });
});

function makeQuestionRow(options: {
  readonly id: string;
  readonly status: "pending" | "waiting" | "cancelled" | "failed" | "completed";
  readonly title?: string | null;
  readonly allowCustomAnswer?: boolean;
  readonly optionsList?: readonly {
    readonly label: string;
    readonly description: string;
    readonly value?: string;
  }[];
  readonly runtimeRequestStatus?: OrchestrationV2RuntimeRequest["status"];
  readonly questionAnswer?: {
    readonly requestId: RuntimeRequestId;
    readonly answers: Record<string, string | readonly string[]>;
    readonly attachmentsByQuestionId: Record<string, readonly never[]>;
  };
}) {
  return {
    ...timelineItem(options.id, 1, firstBinding),
    ...(options.runtimeRequestStatus === undefined
      ? {}
      : { runtimeRequestStatus: options.runtimeRequestStatus }),
    item: {
      ...turnItemBase(options.id, 1, firstBinding),
      type: "user_input_request" as const,
      status: options.status,
      requestId: RuntimeRequestId.make(`req-${options.id}`),
      title: options.title === undefined ? `Question ${options.id}` : options.title,
      questions: [
        {
          id: "q1",
          header: "Target",
          question: "Which target should run?",
          options: options.optionsList ?? [
            { label: "Staging", description: "Pre-production", value: "staging" },
          ],
          multiSelect: false,
          allowCustomAnswer: options.allowCustomAnswer ?? false,
        },
      ],
      ...(options.questionAnswer === undefined ? {} : { questionAnswer: options.questionAnswer }),
    },
  };
}

function renderCard(
  row: ReturnType<typeof makeQuestionRow>,
  runtimeRequestStatus?: OrchestrationV2RuntimeRequest["status"],
) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <TimelineRuntimeRequestCard
        row={row}
        runtimeRequestStatus={runtimeRequestStatus}
        onRespondUserInput={vi.fn()}
      />
    </GTProvider>,
  );
}

it("keeps the original RuntimeUserInputForm export bound to the shared request leaf", () => {
  expect(LegacyRuntimeUserInputForm).toBe(RuntimeUserInputForm);
});

describe("TimelineRuntimeRequestCard authoritative runtimeRequestStatus and Fold-in-place", () => {
  it("renders Expired folded receipt when runtimeRequestStatus is expired even if turn item status is cancelled", () => {
    const rowFromQuery = makeQuestionRow({
      id: "expired-row",
      status: "cancelled",
      runtimeRequestStatus: "expired",
    });
    const htmlFromRow = renderCard(rowFromQuery);
    expect(htmlFromRow).toContain('data-request-status="expired"');
    expect(htmlFromRow).toContain('data-slot="timeline-request-receipt"');
    expect(htmlFromRow).toContain("Expired");
    expect(htmlFromRow).not.toContain("Cancelled");
    expect(htmlFromRow).not.toContain("Send answer");

    const liveOverrideRow = makeQuestionRow({
      id: "expired-live",
      status: "cancelled",
    });
    const htmlFromLive = renderCard(liveOverrideRow, "expired");
    expect(htmlFromLive).toContain('data-request-status="expired"');
    expect(htmlFromLive).toContain("Expired");
    expect(htmlFromLive).not.toContain("Cancelled");
  });

  it("renders Cancelled when runtimeRequestStatus is cancelled or cancelled item has no expiry", () => {
    const cancelledRow = makeQuestionRow({
      id: "cancelled",
      status: "cancelled",
      runtimeRequestStatus: "cancelled",
    });
    const html = renderCard(cancelledRow);
    expect(html).toContain('data-request-status="cancelled"');
    expect(html).toContain('data-slot="timeline-request-receipt"');
    expect(html).toContain("Cancelled");
    expect(html).not.toContain("Expired");
  });

  it("requires recorded answers before rendering Answered and includes concise answer summary on the folded receipt", () => {
    const resolvedWithoutAnswers = makeQuestionRow({
      id: "resolved-empty",
      status: "completed",
      runtimeRequestStatus: "resolved",
    });
    const emptyHtml = renderCard(resolvedWithoutAnswers);
    expect(emptyHtml).toContain('data-request-status="closed"');
    expect(emptyHtml).toContain("Closed");
    expect(emptyHtml).not.toContain("Answered");

    const answeredRow = makeQuestionRow({
      id: "resolved-answered",
      status: "completed",
      runtimeRequestStatus: "resolved",
      questionAnswer: {
        requestId: RuntimeRequestId.make("req-resolved-answered"),
        answers: { q1: "staging" },
        attachmentsByQuestionId: {},
      },
    });
    const answeredHtml = renderCard(answeredRow);
    expect(answeredHtml).toContain('data-request-status="answered"');
    expect(answeredHtml).toContain('data-slot="timeline-request-receipt"');
    expect(answeredHtml).toContain("Staging");
    expect(answeredHtml).toContain("Answered");
    // Details remain collapsed by default in receipt mode.
    expect(answeredHtml).not.toContain('data-slot="timeline-request-receipt-details"');
  });

  it("preserves monotonic terminal request status across synchronizing live and persisted states", () => {
    expect(mergeRuntimeRequestStatus("pending", "expired")).toBe("expired");
    expect(mergeRuntimeRequestStatus("pending", "cancelled")).toBe("cancelled");
    expect(mergeRuntimeRequestStatus("pending", "resolved")).toBe("resolved");
    expect(mergeRuntimeRequestStatus("resolved", "pending")).toBe("resolved");
    expect(mergeRuntimeRequestStatus("expired", "pending")).toBe("expired");
    expect(mergeRuntimeRequestStatus("cancelled", "pending")).toBe("cancelled");
    expect(mergeRuntimeRequestStatus("pending", undefined)).toBe("pending");

    const staleLiveOverExpired = makeQuestionRow({
      id: "stale-sync-expired",
      status: "cancelled",
      runtimeRequestStatus: "expired",
    });
    const html = renderCard(staleLiveOverExpired, "pending");
    expect(html).toContain('data-request-status="expired"');
    expect(html).toContain("Expired");
    expect(html).not.toContain("Cancelled");
    expect(html).not.toContain("Send answer");
  });

  it("renders Closed without an answer form when live status is resolved but turn item is still pending without answers", () => {
    const pendingItemResolvedLive = makeQuestionRow({
      id: "resolved-live-pending-item",
      status: "pending",
    });
    const html = renderCard(pendingItemResolvedLive, "resolved");
    expect(html).toContain('data-request-status="closed"');
    expect(html).toContain("Closed");
    expect(html).not.toContain("Answered");
    expect(html).not.toContain("<form");
    expect(html).not.toContain("Send answer");
  });

  it("renders interactive approval and user-input cards with borderless soft-tonal actions, sr-only option inputs, and progressive custom disclosure", () => {
    const onRespondRuntimeRequest = vi.fn();
    const pendingApproval = {
      ...timelineItem("approval-unified", 2, firstBinding),
      item: {
        ...turnItemBase("approval-unified", 2, firstBinding),
        type: "approval_request" as const,
        status: "waiting" as const,
        requestId: RuntimeRequestId.make("req-approval-unified"),
        requestKind: "command" as const,
        title: "Approve command",
        appName: "Docker",
        prompt: "docker compose up -d",
      },
    };
    const pendingQuestion = makeQuestionRow({
      id: "question-unified",
      status: "waiting",
      title: null,
      allowCustomAnswer: true,
    });
    const resolvedApproval = {
      ...pendingApproval,
      runtimeRequestStatus: "resolved" as const,
      item: {
        ...pendingApproval.item,
        status: "completed" as const,
      },
    };

    const html = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <TimelineRuntimeRequestCard
          row={pendingApproval}
          onRespondRuntimeRequest={onRespondRuntimeRequest}
        />
        <TimelineRuntimeRequestCard
          row={pendingQuestion}
          onRespondRuntimeRequest={onRespondRuntimeRequest}
        />
        <TimelineRuntimeRequestCard row={resolvedApproval} />
      </GTProvider>,
    );
    expect(html).toContain("Approve");
    expect(html).toContain("Deny");
    expect(html).not.toContain('data-slot="timeline-request-icon-badge"');
    expect(html).toContain('data-slot="timeline-runtime-request-app"');
    expect(html).toContain("Docker");
    expect(html).toContain('data-slot="timeline-runtime-request-prompt-prefix"');
    expect(html).toContain('data-slot="timeline-runtime-request-command"');
    expect(html).toContain('data-slot="timeline-runtime-question-head"');
    expect(html).not.toContain('data-slot="timeline-runtime-stepper"');
    expect(html).not.toContain('data-variant="outline"');
    expect(html).not.toContain('data-slot="badge"');
    expect(html).toContain('class="sr-only"');
    expect(html).toContain("Other / custom answer…");
    expect(html).not.toContain("<textarea");
    expect(html).toContain("Send answer");
    expect(html).toContain("Resolved");
  });

  it("paginates multi-question UserInput cards with 1 / N counter and step controls instead of stacking all questions", () => {
    const multiQuestionRow = {
      ...timelineItem("multi-q", 3, firstBinding),
      item: {
        ...turnItemBase("multi-q", 3, firstBinding),
        type: "user_input_request" as const,
        status: "waiting" as const,
        requestId: RuntimeRequestId.make("req-multi-q"),
        title: "Deployment setup",
        questions: [
          {
            id: "q-env",
            header: "Environment",
            question: "Which environment should run?",
            options: [{ label: "Staging", description: "Pre-production", value: "staging" }],
            multiSelect: false,
            allowCustomAnswer: false,
          },
          {
            id: "q-region",
            header: "Region",
            question: "Which region should host it?",
            options: [{ label: "Tokyo", description: "ap-northeast-1", value: "apne1" }],
            multiSelect: false,
            allowCustomAnswer: false,
          },
        ],
      },
    };

    const html = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <TimelineRuntimeRequestCard row={multiQuestionRow} onRespondUserInput={vi.fn()} />
      </GTProvider>,
    );

    expect(html).toContain('data-slot="timeline-runtime-stepper"');
    expect(html).toContain("1 / 2");
    expect(html).toContain('aria-label="Previous question"');
    expect(html).toContain('aria-label="Next question"');
    expect(html).toContain("Which environment should run?");
    expect(html).not.toContain("Which region should host it?");
  });
});

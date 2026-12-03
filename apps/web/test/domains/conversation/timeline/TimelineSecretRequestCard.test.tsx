import {
  secretRequestAnswerInput,
  secretRequestFailureMessage,
  type SecretRequestItem,
  type SecretRequestSource,
} from "@exodus/client-runtime/access";
import { SecretProviderId } from "@exodus/contracts/access";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vite-plus/test";

import {
  executeSecretAnswer,
  TimelineSecretRequestCard,
} from "~/domains/conversation/timeline/requests/TimelineSecretRequestCard";
import { TimelineRow } from "~/domains/conversation/timeline/TimelineRow";
import { firstBinding, secondBinding, timelineItem, turnItemBase } from "./timeline.test-fixtures";

beforeAll(async () => {
  await initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });
});

function renderEn(node: ReactNode): string {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

function makeSecretItem(overrides: Partial<SecretRequestItem> = {}): SecretRequestItem {
  return {
    ...turnItemBase("secret-1", 1, firstBinding, { status: "waiting", completedAt: null }),
    type: "secret_request",
    label: "Stripe webhook secret",
    reason: "Required to verify incoming webhook signatures.",
    secretStatus: "pending",
    ...overrides,
  };
}

const onePasswordSource: SecretRequestSource = {
  id: SecretProviderId.make("op-work"),
  label: "1Password Work",
  isReference: (reference) => reference.startsWith("op://") && reference.split("/").length >= 5,
  referencePlaceholder: "op://vault/item/field",
  invalidReferenceMessage: "Use a 1Password reference like op://vault/item/field.",
};

describe("TimelineSecretRequestCard", () => {
  it("distinguishes secretRef vs 24h file delivery privacy notes and validates external setup links", () => {
    const secretRefHtml = renderEn(
      <TimelineSecretRequestCard
        item={makeSecretItem({ url: "https://dashboard.stripe.com/webhooks" })}
        onAnswer={vi.fn()}
      />,
    );
    expect(secretRefHtml).toContain('data-slot="timeline-secret-request"');
    expect(secretRefHtml).not.toContain('data-slot="timeline-request-icon-badge"');
    expect(secretRefHtml).toContain('data-request-status="pending"');
    expect(secretRefHtml).toContain("Stripe webhook secret");
    expect(secretRefHtml).toContain("Stored securely, never shown to the agent");
    expect(secretRefHtml).toContain('href="https://dashboard.stripe.com/webhooks"');
    expect(secretRefHtml).toContain("dashboard.stripe.com");
    expect(secretRefHtml).toContain('type="password"');
    expect(secretRefHtml).toContain('aria-label="Show Stripe webhook secret"');
    expect(secretRefHtml).toContain("Decline");
    expect(secretRefHtml).toContain("Save");
    expect(secretRefHtml).not.toContain('data-variant="outline"');

    const fileSingleHtml = renderEn(
      <TimelineSecretRequestCard
        item={makeSecretItem({
          delivery: "file",
          url: "javascript:alert(1)",
        })}
        onAnswer={vi.fn()}
      />,
    );
    expect(fileSingleHtml).toContain(
      "Kept out of chat, in a private file this agent&#x27;s commands can read for 24 hours",
    );
    expect(fileSingleHtml).not.toContain("javascript:");
    expect(fileSingleHtml).not.toContain('data-slot="timeline-secret-request-link"');
  });

  it("supports multi-field requests with mixed cleartext and masked password inputs", () => {
    const multiItem = makeSecretItem({
      label: "Registry credentials",
      delivery: "file",
      fields: [
        { name: "email", label: "Account email", placeholder: "you@example.com", secret: false },
        { name: "token", label: "Access token", placeholder: "npm_...", secret: true },
      ],
    });
    const html = renderEn(
      <TimelineSecretRequestCard
        item={multiItem}
        sources={[onePasswordSource]}
        onAnswer={vi.fn()}
      />,
    );
    expect(html).toContain("Account email");
    expect(html).toContain("Access token");
    expect(html).toContain('type="text"');
    expect(html).toContain('type="password"');
    // Multi-field requests never show single-value Vault reference mode tabs.
    expect(html).not.toContain("Vault reference");
    expect(html).toContain("Show Access token");
    expect(html).not.toContain("Show Account email");
    expect(html).toContain(
      "Kept out of chat, in private files this agent&#x27;s commands can read for 24 hours",
    );
  });

  it("supports Secret Provider reference mode on single-field cards and validates reference syntax", () => {
    const item = makeSecretItem();
    const html = renderEn(
      <TimelineSecretRequestCard
        item={item}
        sources={[onePasswordSource]}
        defaultMode="reference"
        onAnswer={vi.fn()}
      />,
    );
    expect(html).toContain("Enter value");
    expect(html).toContain("Vault reference");
    expect(html).toContain('data-slot="timeline-secret-mode-pill"');
    expect(html).toContain("1Password Work");
    expect(html).toContain('placeholder="op://vault/item/field"');

    expect(
      secretRequestAnswerInput(item, {
        type: "reference",
        source: onePasswordSource,
        reference: "not-a-ref",
      }),
    ).toBeNull();

    expect(
      secretRequestAnswerInput(item, {
        type: "reference",
        source: onePasswordSource,
        reference: "op://Engineering/Stripe/webhook_secret",
      }),
    ).toEqual({
      threadId: item.threadId,
      turnItemId: item.id,
      answer: {
        type: "reference",
        reference: {
          provider: onePasswordSource.id,
          reference: "op://Engineering/Stripe/webhook_secret",
        },
      },
    });
  });

  it("sanitizes unknown transport failures so typed plaintext secrets never leak into UI errors", async () => {
    const leakedError = new Error("Socket failed while sending whsec_SUPER_SECRET_12345");
    const outcome = await executeSecretAnswer(
      async () => {
        throw leakedError;
      },
      { type: "save", values: { "": "whsec_SUPER_SECRET_12345" } },
    );

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      const uiMessage = secretRequestFailureMessage(outcome.failure);
      expect(uiMessage).toBe("Could not answer the request. Try again.");
      expect(uiMessage).not.toContain("whsec_SUPER_SECRET_12345");
    }

    const knownServerFailure = {
      _tag: "SecretRequestError",
      message: "1Password vault is locked.",
    };
    expect(secretRequestFailureMessage(knownServerFailure)).toBe("1Password vault is locked.");
  });

  it("folds saved, declined, cancelled, and inherited pending cards into locked single-line receipts without inputs", () => {
    const savedHtml = renderEn(
      <TimelineSecretRequestCard item={makeSecretItem({ secretStatus: "saved" })} />,
    );
    expect(savedHtml).toContain('data-folded="true"');
    expect(savedHtml).toContain('data-locked="true"');
    expect(savedHtml).toContain("Saved securely and kept private");
    expect(savedHtml).not.toContain("<input");

    const declinedHtml = renderEn(
      <TimelineSecretRequestCard item={makeSecretItem({ secretStatus: "declined" })} />,
    );
    expect(declinedHtml).toContain("Declined");
    expect(declinedHtml).not.toContain("<input");

    const cancelledHtml = renderEn(
      <TimelineSecretRequestCard item={makeSecretItem({ secretStatus: "cancelled" })} />,
    );
    expect(cancelledHtml).toContain("Request ended");
    expect(cancelledHtml).not.toContain("<input");

    const inheritedRow = {
      ...timelineItem("secret-inherited", 2, secondBinding),
      item: makeSecretItem({ id: turnItemBase("secret-inherited", 2, firstBinding).id }),
    };
    const rowHtml = renderEn(
      <TimelineRow
        row={{ kind: "item", key: "k-sec", item: inheritedRow }}
        environmentId={null}
        onOpenAnchor={vi.fn()}
      />,
    );
    expect(rowHtml).toContain('data-display-kind="pending-elsewhere"');
    expect(rowHtml).toContain("Waiting for an answer in the original thread");
    expect(rowHtml).not.toContain("<input");
  });
});

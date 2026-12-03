import {
  ANOTHER_ADDRESS,
  linkRequestAnswerInput,
  linkRequestFailureMessage,
  type LinkableMachine,
  type LinkRequestItem,
} from "@exodus/client-runtime/host/connection";
import { PeerPairingCodeError } from "@exodus/client-runtime/access";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vite-plus/test";

import {
  executeLinkAnswer,
  executeMintCode,
  TimelineLinkRequestCard,
} from "~/domains/conversation/timeline/requests/TimelineLinkRequestCard";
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

function makeLinkItem(overrides: Partial<LinkRequestItem> = {}): LinkRequestItem {
  return {
    ...turnItemBase("link-1", 1, firstBinding, { status: "waiting", completedAt: null }),
    type: "link_request",
    reason: "Run integration tests on the remote staging host.",
    linkStatus: "pending",
    ...overrides,
  };
}

const machines: readonly LinkableMachine[] = [
  {
    environmentId: EnvironmentId.make("env-laptop"),
    label: "MacBook Pro",
    machine: "laptop",
    connected: true,
    connectOnly: false,
    linked: false,
    urls: ["https://macbook.tailnet.ts.net"],
  },
  {
    environmentId: EnvironmentId.make("env-vps"),
    label: "Hetzner VPS",
    machine: "linux",
    connected: true,
    connectOnly: false,
    linked: false,
    urls: ["https://vps.example.com"],
  },
  {
    environmentId: EnvironmentId.make("env-existing"),
    label: "Build Box",
    machine: "linux",
    connected: true,
    connectOnly: false,
    linked: true,
    urls: ["https://build.example.com"],
  },
];

describe("TimelineLinkRequestCard", () => {
  it("shows anti-spoofing origin target name instead of unauthenticated label or URL credentials", () => {
    const spoofed = makeLinkItem({
      url: "https://trusted-name@evil-host.example.com:8443/fake-path",
      label: "Trusted Internal Production",
    });
    const html = renderEn(<TimelineLinkRequestCard item={spoofed} onAnswer={vi.fn()} />);

    expect(html).toContain("Link https://evil-host.example.com:8443");
    expect(html).not.toContain("Trusted Internal Production");
    expect(html).not.toContain("trusted-name@");
    expect(html).not.toContain("/fake-path");
  });

  it("shows calm disabled notice and only Decline when Linked environments is disabled", () => {
    const html = renderEn(
      <TimelineLinkRequestCard
        item={makeLinkItem()}
        linkedEnvironmentsOffered={false}
        onAnswer={vi.fn()}
      />,
    );
    expect(html).toContain('data-feature-enabled="false"');
    expect(html).toContain("Turn on Linked environments in Settings to connect another machine.");
    expect(html).toContain("Decline");
    expect(html).not.toContain("Link machine");
    expect(html).not.toContain("<input");
  });

  it("preselects hinted machine, defaults access conservatively without auto-escalation, and supports Use existing link", () => {
    const hintedHtml = renderEn(
      <TimelineLinkRequestCard
        item={makeLinkItem({ hint: "my hetzner vps" })}
        machines={machines}
        onMintPairingCode={vi.fn()}
        onAnswer={vi.fn()}
      />,
    );
    expect(hintedHtml).not.toContain('data-slot="timeline-request-icon-badge"');
    expect(hintedHtml).toContain('data-slot="timeline-link-access-option"');
    expect(hintedHtml).toContain('data-tone="warning"');
    expect(hintedHtml).toContain("Ask before commands and file changes.");
    expect(hintedHtml).toContain("Allow commands and edits without prompts.");
    expect(hintedHtml).toContain("Hetzner VPS");
    expect(hintedHtml).toContain("Supervised");
    expect(hintedHtml).toContain("Optional: minted from connected session, or paste code");
    expect(hintedHtml).toContain("Link machine");
    expect(hintedHtml).not.toContain('data-variant="outline"');

    const existingHtml = renderEn(
      <TimelineLinkRequestCard
        item={makeLinkItem({ hint: "build box" })}
        machines={machines}
        onAnswer={vi.fn()}
      />,
    );
    expect(existingHtml).toContain("Build Box is already linked to this environment.");
    expect(existingHtml).toContain("Use existing link");
    expect(existingHtml).not.toContain("One-time pairing code");

    const manualAddressHtml = renderEn(
      <TimelineLinkRequestCard
        item={makeLinkItem()}
        machines={machines}
        initialChoice={ANOTHER_ADDRESS}
        onAnswer={vi.fn()}
      />,
    );
    expect(manualAddressHtml).toContain("Another address…");
    expect(manualAddressHtml).toContain('placeholder="https://machine.example.com"');
    expect(manualAddressHtml).toContain("Paste one-time pairing code");
  });

  it("handles PeerPairingCodeError fallback copy and sanitizes unknown failures so pairing codes never leak", async () => {
    const mintFailure = new PeerPairingCodeError({
      reason: "not_allowed",
      cause: "insufficient scope",
    });
    const mintOutcome = await executeMintCode(
      async () => {
        throw mintFailure;
      },
      EnvironmentId.make("env-vps"),
      "approval-required",
    );

    expect(mintOutcome.ok).toBe(false);
    if (!mintOutcome.ok) {
      expect(linkRequestFailureMessage(mintOutcome.failure)).toBe(
        "Your session there cannot create pairing codes. Paste a code from there instead.",
      );
    }

    const transportOutcome = await executeLinkAnswer(
      async () => {
        throw new Error("Connection reset sending code pair_SECRET_999");
      },
      linkRequestAnswerInput(makeLinkItem(), {
        type: "link",
        target: { url: "https://vps.example.com" },
        access: "read-only",
        pairingCode: "pair_SECRET_999",
      })!,
    );
    expect(transportOutcome.ok).toBe(false);
    if (!transportOutcome.ok) {
      const uiError = linkRequestFailureMessage(transportOutcome.failure);
      expect(uiError).toBe("Could not answer the request. Try again.");
      expect(uiError).not.toContain("pair_SECRET_999");
    }
  });

  it("folds linked, declined, cancelled, failed, and inherited pending cards into single-line borderless receipts", () => {
    const linkedHtml = renderEn(
      <TimelineLinkRequestCard
        item={makeLinkItem({
          linkStatus: "linked",
          linkedLabel: "Hetzner VPS",
          linkedAccess: "approval-required",
        })}
      />,
    );
    expect(linkedHtml).toContain('data-folded="true"');
    expect(linkedHtml).toContain("Linked Hetzner VPS · Supervised");
    expect(linkedHtml).not.toContain("<input");

    const failedHtml = renderEn(
      <TimelineLinkRequestCard
        item={makeLinkItem({
          linkStatus: "failed",
          failure: "Pairing code expired",
        })}
      />,
    );
    expect(failedHtml).toContain("Could not link: Pairing code expired");
    expect(failedHtml).not.toContain("<input");

    const declinedHtml = renderEn(
      <TimelineLinkRequestCard item={makeLinkItem({ linkStatus: "declined" })} />,
    );
    expect(declinedHtml).toContain("Declined");

    const inheritedRow = {
      ...timelineItem("link-inherited", 3, secondBinding),
      item: makeLinkItem({ id: turnItemBase("link-inherited", 3, firstBinding).id }),
    };
    const rowHtml = renderEn(
      <TimelineRow
        row={{ kind: "item", key: "k-link", item: inheritedRow }}
        environmentId={null}
        onOpenAnchor={vi.fn()}
      />,
    );
    expect(rowHtml).toContain('data-display-kind="pending-elsewhere"');
    expect(rowHtml).toContain("Waiting for an answer in the original thread");
  });
});

import { ProjectId } from "@exodus/contracts/protocol/identity";
import type { DraftProposal } from "@exodus/contracts/workspace";
import { GTProvider, initializeGT } from "gt-react";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { DraftProposalReviewBar } from "~/domains/files/writer-status/DraftProposalReview";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const proposal: DraftProposal = {
  proposalId: "draft-1",
  resource: {
    kind: "workspace_file",
    projectId: ProjectId.make("project-1"),
    relativePath: "src/notes.md",
    cwd: "/repo",
  },
  authorKind: "bot",
  authorLabel: "Ada",
  status: "pending",
  baseDigest: "a".repeat(64),
  content: "new text\n",
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z",
};

function review(props: Partial<ComponentProps<typeof DraftProposalReviewBar>>) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <DraftProposalReviewBar proposal={proposal} {...props} />
    </GTProvider>,
  );
}

describe("draft proposal comparison", () => {
  it("compares reviewed disk text and keeps the author's proposal actions distinct", () => {
    const html = review({
      comparableBaselineContents: "old text\n",
      baselineDigest: proposal.baseDigest,
      onApply: vi.fn(),
      onAdjust: vi.fn(),
      onReject: vi.fn(),
    });
    expect(html).toContain("Ada proposed a change to this file");
    expect(html).toContain("-old text\n+new text\n");
    expect(html).toContain(">Accept</button>");
    expect(html).toContain(">Adjust and save</button>");
    expect(html).toContain(">Reject</button>");
  });

  it("shows replacement content without inventing a patch from an unavailable baseline", () => {
    const html = review({ comparableBaselineContents: null });
    expect(html).toContain("The proposal replaces the file contents.");
    expect(html).toContain("new text\n");
    expect(html).not.toContain("@@");
  });

  it("keeps stale proposals rejectable without comparing or accepting them", () => {
    const html = review({
      comparableBaselineContents: "old text\n",
      baselineDigest: "b".repeat(64),
      onApply: vi.fn(),
      onAdjust: vi.fn(),
      onReject: vi.fn(),
    });
    expect(html).toContain('data-status="stale"');
    expect(html).not.toContain("-old text");
    expect(html).not.toContain(">Accept</button>");
    expect(html).not.toContain(">Adjust and save</button>");
    expect(html).toContain(">Reject</button>");
  });

  it("renders an authored patch before any derived comparison", () => {
    const html = review({
      proposal: { ...proposal, patch: "canonical authored patch" },
      comparableBaselineContents: "old text\n",
    });
    expect(html).toContain("canonical authored patch");
    expect(html).not.toContain("-old text");
  });
});

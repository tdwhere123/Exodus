import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";

import { BranchRailPreviewCard } from "~/domains/conversation/branch-rail/BranchRailPreviewCard";
import {
  type BranchRailTurn,
  SmartBranchRail,
} from "~/domains/conversation/branch-rail/SmartBranchRail";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function render(node: ReactNode) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

const plainTurn = {
  id: "start",
  kind: "turn",
  role: "user",
  parentId: null,
  branchId: "main",
  markdown: "Let's discuss the notes.",
  authorLabel: "You",
  timestamp: "09:12",
} satisfies BranchRailTurn;

it("draws distinct ticks only beside chapter and segment turns", () => {
  const items: BranchRailTurn[] = [
    plainTurn,
    {
      ...plainTurn,
      id: "chapter",
      parentId: "start",
      landmark: { kind: "chapter", label: "Review notes" },
    },
    {
      ...plainTurn,
      id: "segment",
      parentId: "chapter",
      landmark: { kind: "segment", label: "Project planning" },
    },
  ];
  const html = render(
    <SmartBranchRail
      items={items}
      activeBranchId="main"
      visibleRange={null}
      onSelectTurn={() => {}}
    />,
  );

  expect(html.match(/data-branch-landmark=/g)).toHaveLength(2);
  expect(html).toMatch(/data-branch-landmark="chapter"><line[^>]*><\/line><circle/);
  expect(html).toMatch(/data-branch-landmark="segment"><line[^>]*><\/line><\/g>/);
  expect(html).toContain('aria-description="Review notes"');
  expect(html).toContain('aria-description="Project planning"');
});

it("shows the landmark separately from the excerpt and branch label in the preview", () => {
  const html = render(
    <BranchRailPreviewCard
      role="assistant"
      authorLabel="Lin"
      excerpt="Keep the notes together."
      timestamp="09:14"
      landmarkLabel="Review notes"
      branchLabel="Draft review"
      top={40}
    />,
  );
  expect(html).toContain('data-branch-part="preview-dot" data-role="assistant"');
  expect(html).toContain('data-branch-part="preview-fork-dot"');
  expect(html).not.toContain("<svg");
  expect(html).toContain('data-branch-part="preview-landmark">Review notes</span>');
  expect(html).toContain("Keep the notes together.");
  expect(html).toContain("Draft review");
});

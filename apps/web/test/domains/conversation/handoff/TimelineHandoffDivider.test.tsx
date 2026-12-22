// @effect-diagnostics nodeBuiltinImport:off - verifies handoff stylesheet contract on disk.
import * as NodeFS from "node:fs";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";

import { TimelineHandoffDivider } from "~/domains/conversation/handoff/TimelineHandoffDivider";
import { TurnChangeCapsule } from "~/domains/conversation/handoff/TurnChangeCapsule";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function render(node: ReactNode) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

it("shows ordinary model switches and chapter landmarks as plain markers", () => {
  const html = render(
    <>
      <TimelineHandoffDivider kind="model-switch" modelLabel="Pi Model" handoffItems={[]} />
      <TimelineHandoffDivider kind="chapter" title="Index work" timeLabel="Monday" />
    </>,
  );
  expect(html).toContain('data-slot="provider-mark"');
  expect(html).toContain("Switched to Pi Model · Continuing current context");
  expect(html).toContain("Index work");
  expect(html).toContain("Monday");
  expect(html).not.toContain("<button");
});

it("renders directional provider endpoints when fromModelLabel differs from modelLabel", () => {
  const directional = render(
    <TimelineHandoffDivider
      kind="model-switch"
      fromModelLabel="Claude Opus 5.5"
      modelLabel="GPT-6.2 Astra"
      summary="Kept six recent turns."
    />,
  );
  expect(directional).toContain('data-provider-mark="anthropic"');
  expect(directional).toContain('data-provider-mark="openai"');
  expect(directional).toContain('data-slot="handoff-endpoint">Claude Opus 5.5<');
  expect(directional).toContain('data-slot="handoff-arrow" aria-hidden="true">→<');
  expect(directional).toContain('data-slot="handoff-endpoint" data-target="">GPT-6.2 Astra<');
  expect(directional).toContain("Carried-over context");
  expect(directional).not.toContain("Switched to");

  const sameEndpoint = render(
    <TimelineHandoffDivider
      kind="model-switch"
      fromModelLabel="Claude Sonnet 4.5"
      modelLabel="Claude Sonnet 4.5"
    />,
  );
  expect(sameEndpoint).toContain("Switched to Claude Sonnet 4.5 · Continuing current context");
});

it("renders live thinking dots and shimmer while context compaction is running", () => {
  const html = render(<TimelineHandoffDivider kind="compaction" status="running" />);
  expect(html).toContain('data-compacting="true"');
  expect(html).toContain('data-slot="thinking-dots"');
  expect(html).toContain('data-slot="activity-shimmer"');
  expect(html).toContain("Compacting context…");
  expect(html).not.toContain("<button");
});

it("offers a collapsed disclosure for a project handoff with carried-over sources", () => {
  const html = render(
    <TimelineHandoffDivider
      kind="segment-switch"
      projectName="Notes"
      handoffItems={[
        {
          id: "recent",
          kind: "recent",
          label: "Earlier reply",
          preview: "Keep the sort stable.",
          onJumpToSource: () => {},
        },
        { id: "omitted", kind: "omitted", label: "Three earlier messages omitted" },
      ]}
    />,
  );
  expect(html).toContain("Switched to Notes");
  expect(html).toContain("Carried-over context");
  expect(html).toContain('aria-expanded="false"');
  expect(html).not.toContain("Keep the sort stable.");
});

it("offers a disclosure for a model handoff or compaction when summary or range is supplied", () => {
  const model = render(
    <TimelineHandoffDivider
      kind="model-switch"
      modelLabel="New model"
      summary="Kept recent messages."
    />,
  );
  expect(model).toContain("Switched to New model");
  expect(model).not.toContain("Continuing current context");
  expect(model).toContain("Carried-over context");
  expect(model).toContain('aria-expanded="false"');

  const modelWithItems = render(
    <TimelineHandoffDivider
      kind="model-switch"
      modelLabel="New model"
      handoffItems={[{ id: "recent", kind: "recent", label: "Earlier reply" }]}
    />,
  );
  expect(modelWithItems).toContain("Carried-over context");

  const compaction = render(
    <TimelineHandoffDivider kind="compaction" status="completed" coveredRange="Turns 1–8" />,
  );
  expect(compaction).toContain("Earlier context compacted · Original preserved");
  expect(compaction).toContain('data-slot="handoff-range-tag">Turns 1–8<');
  expect(compaction).toContain('aria-expanded="false"');
});

it("uses tapered hairlines, unboxed transparent caption typography, and a bar-free recessed details tray in handoff.css", () => {
  const handoffCss = NodeFS.readFileSync(
    new URL("../../../../src/domains/conversation/handoff/handoff.css", import.meta.url),
    "utf8",
  );
  expect(handoffCss).toContain(
    "color-mix(in srgb, var(--ex-text-muted) 22%, var(--ex-border)) 75%",
  );
  expect(handoffCss).toMatch(/\[data-slot="handoff-caption"\][^}]*background:\s*transparent;/s);
  expect(handoffCss).toMatch(/\[data-slot="handoff-range-tag"\][^}]*background:\s*transparent;/s);
  expect(handoffCss).not.toContain(
    '[data-slot="handoff-caption"][data-trigger][data-panel-open],\n[data-slot="turn-change-file"]:hover',
  );
  expect(handoffCss).not.toContain('[data-slot="handoff-details"]::before');
  expect(handoffCss).toMatch(/\[data-slot="handoff-item"\][^}]*background:\s*transparent;/s);
  expect(handoffCss).toMatch(/\[data-slot="handoff-source-jump"\][^}]*background:\s*transparent;/s);
  expect(handoffCss).toMatch(
    /\[data-slot="turn-change-files"\][^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/s,
  );
  expect(handoffCss).toContain('[data-slot="turn-change-files"] > li');
});

it("renders the change totals and exposes file selection only when supplied", () => {
  const props = {
    fileCount: 1,
    additions: 84,
    deletions: 19,
    workspaceCopyLabel: "Independent copy · feat/sort",
    onOpenDiff: () => {},
  };
  const html = render(
    <TurnChangeCapsule
      {...props}
      files={[{ path: "src/sort.ts", additions: 84, deletions: 19 }]}
    />,
  );
  expect(html).toContain("Independent copy · feat/sort");
  expect(html).toContain(">1 file<");
  expect(html).toContain(">+84<");
  expect(html).toContain(">−19<");
  expect(html).toContain('aria-expanded="false"');
  expect(html).toContain("View diff");
  expect(render(<TurnChangeCapsule {...props} />)).not.toContain("aria-expanded");
  expect(render(<TurnChangeCapsule {...props} />)).not.toContain("<svg");
  expect(render(<TurnChangeCapsule {...props} fileCount={0} />)).toBe("");
});

it.each([
  ["idle", "Context compaction"],
  ["pending", "Compacting context…"],
  ["waiting", "Waiting to compact context…"],
  ["failed", "Context compaction failed"],
  ["cancelled", "Context compaction cancelled"],
  ["interrupted", "Context compaction interrupted"],
] as const)("does not promote a %s compaction to a completed one", (status, label) => {
  const html = render(
    <TimelineHandoffDivider
      kind="compaction"
      status={status}
      beforeTokenCount={820}
      afterTokenCount={0}
    />,
  );
  expect(html).toContain(label);
  expect(html).not.toContain("Original preserved");
  expect(html).not.toContain("820 →");
});

it("distinguishes a measured zero from an unavailable context count", () => {
  const html = render(
    <TimelineHandoffDivider kind="compaction" status="completed" beforeTokenCount={0} />,
  );
  expect(html).toContain("0 → Unknown tokens");
  expect(html).toContain("Earlier context compacted");
});

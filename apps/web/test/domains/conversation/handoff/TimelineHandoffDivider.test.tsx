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
  expect(html).toContain("Switched to Pi Model · Continuing current context");
  expect(html).toContain("Index work");
  expect(html).toContain("Monday");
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
  expect(html).toContain("Switched to project Notes");
  expect(html).toContain("What carried over");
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
  expect(model).toContain("What carried over");
  expect(model).toContain('aria-expanded="false"');

  const modelWithItems = render(
    <TimelineHandoffDivider
      kind="model-switch"
      modelLabel="New model"
      handoffItems={[{ id: "recent", kind: "recent", label: "Earlier reply" }]}
    />,
  );
  expect(modelWithItems).toContain("What carried over");

  const compaction = render(<TimelineHandoffDivider kind="compaction" coveredRange="Turns 1–8" />);
  expect(compaction).toContain("Earlier context compacted · Original preserved");
  expect(compaction).toContain('aria-expanded="false"');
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
  expect(html).toContain(">+84<");
  expect(html).toContain(">−19<");
  expect(html).toContain('aria-expanded="false"');
  expect(html).toContain("View diff");
  expect(render(<TurnChangeCapsule {...props} />)).not.toContain("aria-expanded");
  expect(render(<TurnChangeCapsule {...props} fileCount={0} />)).toBe("");
});

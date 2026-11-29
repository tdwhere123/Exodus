import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";

import { ForkAnchorCard } from "./ForkAnchorCard";
import { ForkHeaderBar } from "./ForkHeaderBar";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function render(node: ReactNode) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

it("renders a Fork's own model and the controls to return to main or bring back a conclusion", () => {
  const props = {
    title: "Stable sorting",
    sourceLabel: "From turn 8",
    modelLabel: "Branch model",
    onBack: () => {},
    onSelectModel: () => {},
    onBringBack: () => {},
  };
  const html = render(<ForkHeaderBar {...props} companionOpen onToggleCompanion={() => {}} />);
  expect(html).toContain("Stable sorting");
  expect(html).toContain("From turn 8");
  expect(html).toContain("Back to main");
  expect(html).toContain("Bring back conclusion");
  expect(html).toContain('aria-label="Fork model: Branch model"');
  expect(html).toContain('aria-label="Fork companion card"');
  expect(html).toContain('aria-pressed="true"');
  expect(render(<ForkHeaderBar {...props} />)).not.toContain("Fork companion card");
});

it("renders the Main timeline anchor with the Fork model, turn count, status, and open action", () => {
  const html = render(
    <ForkAnchorCard
      title="Stable sorting"
      turnCount={1}
      statusLabel="In progress"
      modelLabel="Branch model"
      onOpenFork={() => {}}
    />,
  );
  expect(html).toContain("Stable sorting");
  expect(html).toContain("1 turn");
  expect(html).toContain("In progress");
  expect(html).toContain("Branch model");
  expect(html).toContain("Open branch");
});

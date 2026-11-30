import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";

import { ForkAnchorCard } from "~/domains/conversation/fork/ForkAnchorCard";
import { ForkComposerBanner, ForkHeaderBar } from "~/domains/conversation/fork/ForkHeaderBar";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function render(node: ReactNode) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

it("renders a calm Fork header without actions or duplicate model picker by default", () => {
  const minimal = render(<ForkHeaderBar title="Stable sorting" sourceLabel="Mira" />);
  expect(minimal).toContain('data-slot="fork-header"');
  expect(minimal).toContain('data-slot="fork-identity"');
  expect(minimal).toContain("Mira");
  expect(minimal).toContain("Stable sorting");
  expect(minimal).not.toContain('data-slot="fork-actions"');
  expect(minimal).not.toContain("<button");
  expect(minimal).not.toContain("Back to main");
  expect(minimal).not.toContain("Bring back conclusion");

  const withCompanion = render(
    <ForkHeaderBar
      title="Stable sorting"
      sourceLabel="Mira"
      companionOpen
      onToggleCompanion={() => {}}
    />,
  );
  expect(withCompanion).toMatch(/<button[^>]*data-slot="fork-source"[^>]*>Mira<\/button>/);
  expect(withCompanion).toContain('aria-pressed="true"');
  expect(withCompanion).not.toContain('data-slot="fork-actions"');

  const withLegacyActions = render(
    <ForkHeaderBar
      title="Stable sorting"
      sourceLabel="Mira"
      modelLabel="Branch model"
      onSelectModel={() => {}}
      onBack={() => {}}
      onBringBack={() => {}}
    />,
  );
  expect(withLegacyActions).toContain('data-slot="fork-actions"');
  expect(withLegacyActions).toContain("Back to main");
  expect(withLegacyActions).toContain("Bring back conclusion");
  expect(withLegacyActions).not.toContain("Branch model");
});

it("renders ForkComposerBanner as an attached frosted ComposerBanner with branch actions", () => {
  const html = render(
    <ForkComposerBanner
      title="Stable sorting"
      sourceLabel="Mira"
      onBack={() => {}}
      onBringBack={() => {}}
    />,
  );
  expect(html).toContain('data-slot="composer-banner-attachment"');
  expect(html).toContain('data-slot="composer-banner"');
  expect(html).toContain('data-composer-banner-surface="attached"');
  expect(html).toContain('data-testid="fork-composer-banner"');
  expect(html).toContain('data-slot="fork-composer-banner"');
  expect(html).toContain("Stable sorting");
  expect(html).toContain("Branch of Mira");
  expect(html).toContain("Back to main");
  expect(html).toContain("Bring back conclusion");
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

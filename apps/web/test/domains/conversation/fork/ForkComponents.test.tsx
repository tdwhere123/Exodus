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

  const withActions = render(
    <ForkHeaderBar
      title="Stable sorting"
      sourceLabel="Mira"
      onBack={() => {}}
      onBringBack={() => {}}
    />,
  );
  expect(withActions).toContain('data-slot="fork-actions"');
  expect(withActions).toContain("Back to main");
  expect(withActions).toContain("Bring back conclusion");

  const unified = render(
    <ForkHeaderBar
      title="Stable sorting"
      sourceLabel="Mira"
      botAvatar={<span data-testid="fork-avatar">M</span>}
      projectName="Exodus"
      modeBadge={<span data-testid="mode-badge">Native branch</span>}
      statusBadge={<span data-testid="status-badge">Active</span>}
      modelControlSlot={<span data-testid="model-slot">Sonnet 4</span>}
      backLabel="Back to origin conversation"
      onBack={() => {}}
      onBringBack={() => {}}
      onToggleCompanion={() => {}}
    />,
  );
  expect(unified.match(/data-slot="fork-header"/g)).toHaveLength(1);
  expect(unified).toContain('data-testid="fork-avatar"');
  expect(unified).toContain("Branch details: Stable sorting");
  expect(unified).not.toContain("Exodus");
  expect(unified).not.toContain('data-testid="mode-badge"');
  expect(unified).not.toContain('data-testid="status-badge"');
  expect(unified).not.toContain('data-testid="model-slot"');
  expect(unified).toContain("Back to origin conversation");
  expect(unified).toContain("Bring back conclusion");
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
  expect(html).toContain('data-slot="fork-anchor-dot"');
  expect(html).not.toContain('data-slot="fork-anchor-icon"');
  expect(html).toContain("Stable sorting");
  expect(html).toContain("1 turn");
  expect(html).toContain("In progress");
  expect(html).toContain("Branch model");
  expect(html).toContain("Open branch");
});

it("omits an unknown Fork turn count while keeping the known zero, model, and open action", () => {
  function renderAnchor(turnCount: number | null) {
    return render(
      <ForkAnchorCard
        title="Stable sorting"
        turnCount={turnCount}
        statusLabel="Native branch"
        modelLabel="Branch model"
        onOpenFork={() => {}}
      />,
    );
  }
  const unknown = renderAnchor(null);
  expect(unknown).not.toContain("0 turns");
  expect(unknown).toContain("Native branch");
  expect(unknown).toContain("Branch model");
  expect(unknown).toContain("Open branch");
  expect(renderAnchor(0)).toContain("0 turns");
});

import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { AutosaveStatus } from "~/ui/form/AutosaveStatus";
import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";

initializeGT({
  defaultLocale: "en",
  locales: ["en"],
  loadTranslations: async () => ({}),
});

function renderEn(node: ReactNode) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

describe("form primitives", () => {
  it("composes a titled section with an inset group of hairline rows", () => {
    const html = renderEn(
      <FormSection
        title="Appearance"
        description="Theme follows your system by default."
        action={<button type="button">Reset</button>}
      >
        <InsetGroup aria-label="Theme options">
          <FormRow label="Theme" control={<span>Ember</span>} />
          <FormRow label="Reduce motion" description="Fewer transitions." htmlFor="motion" />
        </InsetGroup>
      </FormSection>,
    );
    expect(html).toContain('data-slot="form-section"');
    expect(html).toMatch(/<section aria-labelledby="([^"]+)"[^>]*>.*<h2 id="\1"/u);
    expect(html).toContain('data-slot="form-section-description"');
    expect(html).toContain('data-slot="form-section-action"');
    expect(html).toContain('data-slot="inset-group"');
    expect(html.match(/data-slot="form-row"/gu)).toHaveLength(2);
    expect(html).toContain('<label for="motion" data-slot="form-row-label">');
    expect(html).toContain('data-slot="form-row-control"><span>Ember</span>');
  });

  it("omits optional description and action slots", () => {
    const html = renderEn(
      <FormSection title="Account">
        <FormRow label="Email" />
      </FormSection>,
    );
    expect(html).not.toContain("form-section-description");
    expect(html).not.toContain("form-section-action");
    expect(html).not.toContain("form-row-description");
    expect(html).not.toContain("form-row-control");
    expect(html).toContain('data-layout="horizontal"');
  });

  it("renders navigable rows as a single button and static rows as plain containers", () => {
    const interactive = renderEn(
      <FormRow label="Models" interactive onClick={() => {}} htmlFor="ignored" disabled />,
    );
    expect(interactive.startsWith('<button type="button" data-interactive=""')).toBe(true);
    expect(interactive).toContain("disabled");
    expect(interactive).toContain('data-disabled=""');
    expect(interactive).not.toContain("<label");

    const stacked = renderEn(<FormRow label="About me" layout="stacked" />);
    expect(stacked.startsWith("<div")).toBe(true);
    expect(stacked).toContain('data-layout="stacked"');
    expect(stacked).not.toContain("data-interactive");
  });

  it("keeps the autosave live region mounted and quiet when idle", () => {
    const idle = renderEn(<AutosaveStatus status="idle" />);
    expect(idle).toContain('role="status"');
    expect(idle).toContain('aria-live="polite"');
    expect(idle).toContain('data-status="idle"');
    expect(idle).not.toContain("autosave-status-message");

    expect(renderEn(<AutosaveStatus status="saving" />)).toContain("Saving…");
    expect(renderEn(<AutosaveStatus status="saved" />)).toContain("Saved");

    const error = renderEn(<AutosaveStatus status="error" errorMessage="Disk is read-only" />);
    expect(error).toContain('data-status="error"');
    expect(error).toMatch(/Couldn(?:'|&#x27;|&#39;)t save/u);
    expect(error).toContain("Disk is read-only");
  });
});

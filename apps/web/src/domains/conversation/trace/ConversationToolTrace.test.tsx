import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";

import { ConversationToolTrace } from "./ConversationToolTrace";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function render(node: ReactNode) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

const steps = [
  {
    id: "read",
    kind: "read",
    label: "Read sort.ts",
    detail: "src/sort.ts",
    actionLabel: "Open file",
    onAction: () => {},
  },
  {
    id: "command",
    kind: "command",
    label: "Run check",
    monoOutput: "vp lint --",
    status: "running",
  },
] as const;

it("shows one collapsed disclosure line for a running tool trace", () => {
  const html = render(
    <ConversationToolTrace
      summary="Reading source"
      durationLabel="4.2s"
      status="running"
      steps={steps}
    />,
  );
  expect(html).toContain('aria-expanded="false"');
  expect(html).toContain('aria-label="Running"');
  expect(html).toContain("Reading source");
  expect(html).toContain("4.2s");
  expect(html).not.toContain("vp lint --");
  expect(html).not.toContain("Completed");
});

it("renders plain detail, monospace output and the supplied action for an expanded trace", () => {
  const html = render(
    <ConversationToolTrace summary="Checking source" defaultExpanded steps={steps} />,
  );
  expect(html).toContain('aria-expanded="true"');
  expect(html).toContain("src/sort.ts");
  expect(html).toContain("<code>vp lint --</code>");
  expect(html.match(/<pre/g)).toHaveLength(1);
  expect(html).toContain(">Open file</button>");
  expect(html).not.toContain("Completed");
});

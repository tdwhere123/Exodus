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
    status: "done",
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

it("keeps command output behind its own disclosure and finished steps quiet", () => {
  const html = render(
    <ConversationToolTrace summary="Checking source" defaultExpanded steps={steps} />,
  );
  expect(html).toContain('aria-expanded="true"');
  expect(html).toContain("src/sort.ts");
  expect(html).not.toContain("vp lint --");
  expect(html).toContain('aria-expanded="false"');
  expect(html).toContain(">Open file</button>");
  expect(html).not.toContain("Completed");
});

it("identifies failures on the summary and the failed step", () => {
  const html = render(
    <ConversationToolTrace
      summary="Checking files"
      status="error"
      defaultExpanded
      steps={[{ id: "search", kind: "search", label: "Search source", status: "error" }]}
    />,
  );
  expect(html.match(/>Failed</g)).toHaveLength(2);
  expect(html).not.toContain('role="status"');
});

it("shows the empty history inside the open disclosure", () => {
  expect(render(<ConversationToolTrace summary="Tool use" steps={[]} defaultExpanded />)).toContain(
    "No steps recorded",
  );
});

it("tags semantic step kinds and renders the optional separator hairline", () => {
  const html = render(
    <ConversationToolTrace
      summary="Edited comparator"
      defaultExpanded
      separator
      steps={[
        { id: "edit", kind: "edit", label: "Update comparator", detail: "src/sort.ts" },
        { id: "cmd", kind: "command", label: "Run tests", monoOutput: "ok", status: "running" },
      ]}
    />,
  );
  expect(html).toContain('data-separator="true"');
  expect(html).toContain('data-slot="reveal-disclosure"');
  expect(html).toContain('data-kind="edit"');
  expect(html).toContain('data-kind="command"');
  expect(html).toContain('data-slot="tool-trace-inline-detail"');
});

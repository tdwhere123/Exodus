// @effect-diagnostics nodeBuiltinImport:off - verifies tool trace stylesheet contract on disk.
import * as NodeFS from "node:fs";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

import { Eye, Robot } from "~/ui/icons";

import { WorkLogRow } from "~/domains/conversation/rows/WorkLog";
import {
  ConversationToolTrace,
  type ToolTraceStep,
} from "~/domains/conversation/trace/ConversationToolTrace";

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

it("aligns read and delegate icons with WorkLog and keeps multi-line or output steps behind disclosure", () => {
  const richSteps: readonly ToolTraceStep[] = [
    { id: "think", kind: "thinking", label: "Plan changes" },
    { id: "read", kind: "read", label: "Read file", detail: "src/sort.ts" },
    {
      id: "multiline",
      kind: "edit",
      label: "Edit comparator",
      detail: "line 1\nline 2",
    },
    {
      id: "delegate",
      kind: "delegate",
      label: "Delegate audit",
      detail: "worker-1",
      monoOutput: "done",
    },
  ];
  const html = render(
    <ConversationToolTrace summary="Inspected files" defaultExpanded steps={richSteps} />,
  );

  expect(html).toContain(renderToStaticMarkup(<Eye size={15} aria-hidden="true" />));
  expect(html).toContain(renderToStaticMarkup(<Robot size={15} aria-hidden="true" />));
  // Only the single-line detail without monoOutput renders inline.
  expect(html.match(/data-slot="tool-trace-inline-detail"/g)).toHaveLength(1);
  expect(html).toContain(">src/sort.ts</span>");
  expect(html).not.toContain("line 1\nline 2");
  expect(html).not.toContain(">worker-1<");
  // Three expandable steps expose keyboard-focusable WorkLog disclosure buttons.
  expect(html.match(/role="button" tabindex="0" aria-expanded="false"/g)).toHaveLength(3);
  expect(html).toContain("focus-visible:ring-2 focus-visible:ring-inset");
});

it("keeps tool trace styling monochrome and unboxed without rail borders or colored kinds", () => {
  const traceCss = NodeFS.readFileSync(
    new URL("../../../../src/domains/conversation/trace/trace.css", import.meta.url),
    "utf8",
  );
  expect(traceCss).not.toContain('[data-kind="edit"]');
  expect(traceCss).not.toContain('[data-kind="delegate"]');
  expect(traceCss).not.toContain('[data-kind="command"]');
  expect(traceCss).not.toContain('[data-status="running"]');
  expect(traceCss).toContain('[data-slot="tool-trace-icon"][data-status="error"]');
  expect(traceCss).toContain("border-inline-start: none;");
  expect(traceCss).not.toContain("var(--ex-code-bg)");
  expect(traceCss).not.toMatch(/\[data-slot="tool-trace-detail"\][^}]*border/s);
});

it("prevents pointer focus on WorkLog disclosure buttons while preserving keyboard focusability", () => {
  type DivElement = ReactElement<{
    readonly onMouseDown?: (event: {
      readonly button: number;
      readonly preventDefault: () => void;
    }) => void;
    readonly tabIndex?: number;
    readonly className?: string;
  }>;
  type LineElement = ReactElement<
    Record<string, unknown>,
    (props: Record<string, unknown>) => DivElement
  >;

  function renderWorkLogLine(props: Parameters<typeof WorkLogRow>[0]): DivElement {
    let rowElement: ReactElement<{ readonly children: readonly [LineElement, ReactNode] }> | null =
      null;
    function Probe() {
      rowElement = WorkLogRow(props) as ReactElement<{
        readonly children: readonly [LineElement, ReactNode];
      }>;
      return rowElement;
    }
    renderToStaticMarkup(<Probe />);
    const lineElement = rowElement!.props.children[0];
    return lineElement.type(lineElement.props);
  }

  const forwardedMouseDown = vi.fn();
  const interactiveLine = renderWorkLogLine({
    label: "Run check",
    toggle: {
      role: "button",
      tabIndex: 0,
      "aria-expanded": false,
      onMouseDown: forwardedMouseDown,
    },
  });

  const primaryPreventDefault = vi.fn();
  interactiveLine.props.onMouseDown?.({ button: 0, preventDefault: primaryPreventDefault });
  expect(forwardedMouseDown).toHaveBeenCalledTimes(1);
  expect(primaryPreventDefault).toHaveBeenCalledTimes(1);

  const secondaryPreventDefault = vi.fn();
  interactiveLine.props.onMouseDown?.({ button: 2, preventDefault: secondaryPreventDefault });
  expect(forwardedMouseDown).toHaveBeenCalledTimes(2);
  expect(secondaryPreventDefault).not.toHaveBeenCalled();

  expect(interactiveLine.props.tabIndex).toBe(0);
  expect(interactiveLine.props.className).toContain(
    "focus-visible:ring-2 focus-visible:ring-inset",
  );

  const staticLine = renderWorkLogLine({ label: "Static row" });
  const staticPreventDefault = vi.fn();
  staticLine.props.onMouseDown?.({ button: 0, preventDefault: staticPreventDefault });
  expect(staticPreventDefault).not.toHaveBeenCalled();
});

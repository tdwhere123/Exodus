import { describe, expect, it } from "vite-plus/test";
import remarkParse from "remark-parse";
import { unified } from "unified";

import {
  codexDirectiveSources,
  renderCodexInlineDirectivesAsMarkdown,
  splitCodexArtifactTemplateMarkdown,
} from "../../../src/content/directives/codexMarkdownDirectives.ts";
import { parseMarkdownFileLink } from "../../../src/content/markdown/markdownLinks.ts";

interface TestNode {
  readonly type: string;
  readonly url?: string;
  readonly children?: readonly TestNode[];
}

const FILE_CITATION = ':codex-file-citation{path="outputs/report.xlsx" purpose="output"}';
const FOLLOW_UP =
  ':codex-followup[Prepare print version]{prompt="Prepare the document for printing."}';
const ARTIFACT_TEMPLATE =
  '::artifact-template{skill_name="artifact-template-hello-world" skill_directory="/Users/test/.codex/skills/artifact-template-hello-world" display_name="Hello World" artifact_kind="document"}';

function parseOrdinaryMarkdown(markdown: string): TestNode {
  return unified().use(remarkParse).parse(markdown) as TestNode;
}

describe("renderCodexInlineDirectivesAsMarkdown file citation round trips", () => {
  // regression: #12243 copied Codex citations keep their backslashes
  it.each([
    ["C:\\Users\\test\\[draft]\\report.md", "C:\\Users\\test\\[draft]\\report.md"],
    ["\\\\server\\share\\report.md", "\\\\server\\share\\report.md"],
    ["/tmp/report%5C.md", "/tmp/report%5C.md"],
    ["~\\reports\\draft.md", "~/reports/draft.md"],
    ["reports/100% #1? draft.md", "./reports/100% #1? draft.md"],
    ["./reports/draft.md", "./reports/draft.md"],
  ])("preserves the literal path and line: %s", (path, linkPath) => {
    const markdown = renderCodexInlineDirectivesAsMarkdown(
      `:codex-file-citation{path="${path}" line_range_start="7"}`,
    );
    const link = parseOrdinaryMarkdown(markdown).children?.[0]?.children?.[0];

    expect(link?.type).toBe("link");
    expect(parseMarkdownFileLink(link?.url ?? "")).toEqual({ path: linkPath, line: 7 });
  });

  it("keeps an entity-like ampersand in the path literal", () => {
    const markdown = renderCodexInlineDirectivesAsMarkdown(
      ':codex-file-citation{path="/tmp/a&amp;copy;.txt" line_range_start="7"}',
    );
    const link = parseOrdinaryMarkdown(markdown).children?.[0]?.children?.[0];

    expect(link?.type).toBe("link");
    expect(parseMarkdownFileLink(link?.url ?? "")).toEqual({ path: "/tmp/a&copy;.txt", line: 7 });
  });
});

describe("native Markdown adapters", () => {
  it("renders follow-up suggestions as their label Markdown", () => {
    expect(
      renderCodexInlineDirectivesAsMarkdown(
        `- ${FOLLOW_UP}\n- :codex-followup[Review **document**]{prompt="Review it."}`,
      ),
    ).toBe("- Prepare print version\n- Review **document**");
  });

  it.each([
    `\\${FILE_CITATION}`,
    `\`${FILE_CITATION}\``,
    `[See ${FILE_CITATION}](https://example.com)`,
  ])("does not render excluded citation syntax: %s", (markdown) => {
    expect(renderCodexInlineDirectivesAsMarkdown(markdown)).toBe(markdown);
  });

  it("splits artifact cards from surrounding native Markdown", () => {
    expect(splitCodexArtifactTemplateMarkdown(`Before\n\n${ARTIFACT_TEMPLATE}\n\nAfter`)).toEqual([
      { kind: "markdown", markdown: "Before\n\n", sourceOffset: 0 },
      {
        kind: "artifact-template",
        sourceOffset: 8,
        template: {
          artifactKind: "document",
          displayName: "Hello World",
          skillDirectory: "/Users/test/.codex/skills/artifact-template-hello-world",
          skillName: "artifact-template-hello-world",
        },
      },
      {
        kind: "markdown",
        markdown: "\n\nAfter",
        sourceOffset: 8 + ARTIFACT_TEMPLATE.length,
      },
    ]);
  });

  it("leaves malformed and code artifact-template examples in Markdown", () => {
    const malformed = '::artifact-template{display_name="Hello World"}';
    const code = `\`${ARTIFACT_TEMPLATE}\``;
    expect(splitCodexArtifactTemplateMarkdown(malformed)).toEqual([
      { kind: "markdown", markdown: malformed, sourceOffset: 0 },
    ]);
    expect(splitCodexArtifactTemplateMarkdown(code)).toEqual([
      { kind: "markdown", markdown: code, sourceOffset: 0 },
    ]);
  });
});

describe("codexDirectiveSources", () => {
  it("reads nested-bracket follow-up labels as written and tracks Markdown and raw HTML link ancestry", () => {
    const markdown = [
      ':codex-followup[pick {a} or [b]]{prompt="go"}',
      `:codex-file-citation[out.ts]{path="src/out.ts" line_range_start="4"}`,
      `[see :codex-file-citation[m.ts]{path="m.ts"}](https://example.com)`,
      `<a href="https://example.com">:codex-file-citation[h.ts]{path="h.ts"}</a>`,
      ARTIFACT_TEMPLATE,
      `\`${FILE_CITATION}\``,
    ].join("\n\n");

    const directives = codexDirectiveSources(markdown);
    expect(
      directives.map((d) => ({
        name: d.name,
        label: d.label,
        inLink: d.inLink,
        sliced: markdown.slice(d.start, d.end),
        attributes: d.attributes,
      })),
    ).toEqual([
      {
        name: "codex-followup",
        label: "pick {a} or [b]",
        inLink: false,
        sliced: ':codex-followup[pick {a} or [b]]{prompt="go"}',
        attributes: { prompt: "go" },
      },
      {
        name: "codex-file-citation",
        label: "out.ts",
        inLink: false,
        sliced: ':codex-file-citation[out.ts]{path="src/out.ts" line_range_start="4"}',
        attributes: { path: "src/out.ts", line_range_start: "4" },
      },
      {
        name: "codex-file-citation",
        label: "m.ts",
        inLink: true,
        sliced: ':codex-file-citation[m.ts]{path="m.ts"}',
        attributes: { path: "m.ts" },
      },
      {
        name: "codex-file-citation",
        label: "h.ts",
        inLink: true,
        sliced: ':codex-file-citation[h.ts]{path="h.ts"}',
        attributes: { path: "h.ts" },
      },
      {
        name: "artifact-template",
        label: "",
        inLink: false,
        sliced: ARTIFACT_TEMPLATE,
        attributes: {
          skill_name: "artifact-template-hello-world",
          skill_directory: "/Users/test/.codex/skills/artifact-template-hello-world",
          display_name: "Hello World",
          artifact_kind: "document",
        },
      },
    ]);
  });
});

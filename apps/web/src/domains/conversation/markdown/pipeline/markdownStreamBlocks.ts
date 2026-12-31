import { githubHeadingSlug } from "./markdownFragments";

// Definitions, footnotes, raw HTML, container directives and display math can tie blocks together.
// Require whitespace or EOL after `]:` so prose/headings like `[Step 1]:Setup` do not trigger whole-document fallback.
const DOCUMENT_WIDE_SYNTAX = /^ {0,3}(?:\[[^\]\n]+\]:(?=[ \t]|$)|<[A-Za-z!?/]|:::|\$\$)|\[\^/m;
// A backtick fence's info string cannot contain a backtick, so "```a``` is inline" is a code span.
const FENCE_PATTERN = /^ {0,3}(`{3,}(?![^`\n]*`)|~{3,})/;
// After a blank line these still continue the previous block: a list item or indented content.
const CONTINUATION_PATTERN = /^(?:[ \t]|(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$))/;
// Claude insight fences render as one callout, so they stay in one block until the closing rule.
const INSIGHT_OPEN_PATTERN = /^( {0,3})(`?)★ Insight[ \t]+─{3,}\2[ \t]*$/u;
const INSIGHT_CLOSE_PATTERN = /^( {0,3})(`?)─{3,}\2[ \t]*$/u;
// An ATX heading, also inside a list item or blockquote; group 1 is its text.
const ATX_HEADING_PATTERN =
  /^(?:[ \t]*(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t])))*[ \t]*#{1,6}(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
// Setext headings may span a paragraph and containers, so leave their parsing to the renderer.
const SETEXT_UNDERLINE_PATTERN =
  /^(?:[ \t]*(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t])))*[ \t]*(?:=+|-+)[ \t]*$/;

/**
 * Cuts Markdown at blank lines that close every open block, so each piece renders exactly as it
 * would inside the whole text. Returns null when the text uses syntax that spans blocks, such as
 * headings with the same slug, whose ids are numbered across the whole text.
 */
export function splitMarkdownBlocks(text: string): string[] | null {
  // remark-parse strips a leading BOM before recognizing the first heading.
  if (text.startsWith("\ufeff") || text.includes("\r") || DOCUMENT_WIDE_SYNTAX.test(text))
    return null;
  const blocks: string[] = [];
  let blockStart = 0;
  let lineStart = 0;
  let fence: string | null = null;
  let fenceIndent = 0;
  let afterBlankLine = false;
  let insightIndent: string | null = null;
  const headingKeys = new Set<string>();
  const needsWholeHeading = (headingText: string | undefined) => {
    if (headingText === undefined) return false;
    // Inline syntax and URL schemes (`scheme://`) need the renderer before their slug is known;
    // ordinary prose colons (e.g. `## Step 1: Setup` or `## Step 1:Setup`) stay block-local.
    if (/[`*_~[\]<&\\!$]|:(?=\/\/)/.test(headingText)) return true;
    const key = githubHeadingSlug(headingText);
    if (!key) return false;
    if (headingKeys.has(key)) return true;
    headingKeys.add(key);
    return false;
  };
  const headingNeedsWholeDocument = (line: string, mayUnderline = true) =>
    (mayUnderline && SETEXT_UNDERLINE_PATTERN.test(line)) ||
    needsWholeHeading(ATX_HEADING_PATTERN.exec(line)?.[1]);
  // Only a line right after paragraph text can underline it; elsewhere "---" is a thematic break.
  let afterContentLine = false;
  for (const line of text.split("\n")) {
    const opener = FENCE_PATTERN.exec(line)?.[1];
    const mayUnderline = afterContentLine;
    afterContentLine = false;
    if (fence !== null) {
      // A line left of an indented fence may end the list item holding it, which isn't tracked.
      if (/\S/.test(line.slice(0, fenceIndent))) {
        const rest = text.slice(lineStart).split("\n");
        for (const restLine of rest) {
          if (headingNeedsWholeDocument(restLine)) return null;
        }
        break;
      }
      if (
        opener &&
        opener[0] === fence[0] &&
        opener.length >= fence.length &&
        line.trim() === opener
      ) {
        fence = null;
      }
    } else if (insightIndent !== null && INSIGHT_CLOSE_PATTERN.exec(line)?.[1] === insightIndent) {
      insightIndent = null;
      afterBlankLine = false;
    } else if (line.trim() === "") {
      afterBlankLine = true;
    } else {
      if (headingNeedsWholeDocument(line, mayUnderline)) return null;
      afterContentLine = opener === undefined;
      if (
        afterBlankLine &&
        insightIndent === null &&
        lineStart > blockStart &&
        !CONTINUATION_PATTERN.test(line)
      ) {
        blocks.push(text.slice(blockStart, lineStart));
        blockStart = lineStart;
      }
      afterBlankLine = false;
      if (insightIndent === null) insightIndent = INSIGHT_OPEN_PATTERN.exec(line)?.[1] ?? null;
      fence = opener ?? null;
      if (opener) fenceIndent = line.indexOf(opener);
    }
    lineStart += line.length + 1;
  }
  blocks.push(text.slice(blockStart));
  return blocks;
}

const STREAM_TABLE_HEADER_LINE = /^[ \t]*\|[^|\n]+\|(?:[^|\n]*\|)*[ \t]*$/;
const STREAM_TABLE_PARTIAL_SEP = /^[ \t]*\|[\s:|-]*$/;
// A provider packet may end at a bare list marker. Until the next glyph we cannot
// know whether "-" starts a list or underlines the previous paragraph.
const STREAM_PARTIAL_LIST_MARKER = /^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]*$/;

/**
 * While streaming, hold back only ambiguous tail syntax: a bare list marker or
 * an unclosed GFM table header. This avoids incorrect block classification and
 * the resulting full-document reparse. Never mutates settled text.
 */
export function stabilizeStreamingMarkdown(text: string): string {
  const trailingStart = text.lastIndexOf("\n") + 1;
  const partialList = STREAM_PARTIAL_LIST_MARKER.test(text.slice(trailingStart));
  if (!partialList && !text.includes("|")) return text;
  // Never trim inside an unclosed fenced code block.
  let openFence: string | null = null;
  const lines = text.split("\n");
  for (const line of lines) {
    const opener = FENCE_PATTERN.exec(line)?.[1];
    if (openFence !== null) {
      if (
        opener &&
        opener[0] === openFence[0] &&
        opener.length >= openFence.length &&
        line.trim() === opener
      ) {
        openFence = null;
      }
    } else if (opener) {
      openFence = opener;
    }
  }
  if (openFence !== null) return text;
  // No content is lost: the full actual packet remains in StreamTextSmoother,
  // and a settled reply is rendered from the original text.
  if (partialList) return text.slice(0, trailingStart);

  const lastIndex = lines.length - 1;
  const lastLine = lines[lastIndex] ?? "";
  const prevLine = lastIndex > 0 ? (lines[lastIndex - 1] ?? "") : "";
  const prevPrevLine = lastIndex > 1 ? (lines[lastIndex - 2] ?? "") : "";
  if (
    /^[ \t]*\|/.test(lastLine) &&
    !STREAM_TABLE_HEADER_LINE.test(prevLine) &&
    prevLine.trim() === ""
  ) {
    return lines.slice(0, lastIndex).join("\n");
  }
  if (
    lastIndex >= 1 &&
    STREAM_TABLE_PARTIAL_SEP.test(lastLine) &&
    STREAM_TABLE_HEADER_LINE.test(prevLine) &&
    prevPrevLine.trim() === ""
  ) {
    return lines.slice(0, lastIndex - 1).join("\n");
  }
  return text;
}

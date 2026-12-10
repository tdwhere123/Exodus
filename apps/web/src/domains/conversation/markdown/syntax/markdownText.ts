import {
  codexFileCitationMarkdown,
  resolveCodexFileCitationLink,
} from "@exodus/shared/codexFileCitations";

import {
  codexDirectiveSources,
  type CodexDirectiveSource,
} from "@exodus/shared/codexMarkdownDirectives";

const CODEX_DIRECTIVE = /:codex-file-citation|:codex-followup|::artifact-template/;

/** Replaces each directive with what `replacement` returns for it; undefined keeps it. */
function replaceDirectives(
  markdown: string,
  replacement: (directive: CodexDirectiveSource) => string | undefined,
): string {
  if (!CODEX_DIRECTIVE.test(markdown)) return markdown;
  let rendered = markdown;
  const directives = codexDirectiveSources(markdown).sort(
    (left, right) => right.start - left.start,
  );
  for (const directive of directives) {
    const value = replacement(directive);
    if (value !== undefined) {
      rendered = rendered.slice(0, directive.start) + value + rendered.slice(directive.end);
    }
  }
  return rendered;
}

/** A file citation as the Markdown link it shows as, and a follow-up as its label. */
function inlineDirectiveMarkdown(directive: CodexDirectiveSource): string | undefined {
  if (directive.name === "codex-file-citation") {
    const citation = directive.inLink ? null : resolveCodexFileCitationLink(directive.attributes);
    return citation ? codexFileCitationMarkdown(citation) : undefined;
  }
  if (directive.name === "codex-followup") {
    return directive.attributes.prompt?.trim() && directive.label.trim()
      ? directive.label
      : undefined;
  }
  return undefined;
}

export function renderCodexInlineDirectivesAsMarkdown(markdown: string): string {
  return replaceDirectives(markdown, inlineDirectiveMarkdown);
}

import { expandGithubEmojiAliases } from "@exodus/client-runtime/workspace/source-control/pull-request/markdown";
import { resolveChangeRequestMediaUrl } from "@exodus/client-runtime/workspace/source-control/pull-request/references";
import type { ReferenceAutolink } from "@exodus/client-runtime/workspace/source-control/forge/clients";
import {
  compileChatMarkdownHast,
  type ChatMarkdownWebExtensions,
} from "@exodus/shared/markdownWebHast";
import type { Root } from "hast";

import { rehypeChipPunctuation } from "~/domains/conversation/markdown/pipeline/markdownChipPunctuation";
import { rehypeHeadingIds } from "~/domains/conversation/markdown/pipeline/markdownFragments";
import { rehypeTextDirection } from "~/domains/conversation/markdown/pipeline/markdownTextDirection";

/** What a kind of message adds to chat Markdown. Pass a stable object: renderers cache by it. */
export interface MarkdownExtensions {
  /**
   * A sent user message: a single `~` stays text, and a written list number that breaks the
   * sequence stays, so the bubble shows what the composer showed.
   */
  readonly userMessage?: boolean;
  /** Spaces typed at the start of a line show, as the composer showed them (keepLeadingWhitespace). */
  readonly leadingWhitespace?: boolean;
  /** A saved file's Markdown, which must not load URLs or act: links, images and HTML are text. */
  readonly inert?: boolean;
  /** The whole message flattened to one line of text and math, or `fallback` when empty. */
  readonly preview?: { readonly fallback: string; readonly maxLength: number };
  /** A change request's body: root-relative media resolve on its host, and references link. */
  readonly changeRequest?: {
    readonly repositoryUrl: string;
    readonly autolinks: ((text: string) => ReadonlyArray<ReferenceAutolink>) | null;
  };
  /** Expand GitHub `:alias:` emoji shortcodes in prose outside code. */
  readonly githubEmoji?: boolean;
}

export interface MarkdownHastOptions {
  /** `$…$`, `$$…$$`, `\(...\)`, `\[...\]` and closed `math` fences render via KaTeX HTML+MathML. */
  readonly math: boolean;
  /** Soft line breaks render as `<br>`, as remark-breaks does. */
  readonly breaks: boolean;
  /** Raw HTML shows as the text it was written as. */
  readonly escapeHtml: boolean;
  /** `★ Insight ───` blocks render as insight callouts. */
  readonly insights: boolean;
  readonly extensions: MarkdownExtensions;
}

const addHeadingIds = rehypeHeadingIds();
const addTextDirection = rehypeTextDirection();
const groupChipPunctuation = rehypeChipPunctuation();

const webExtensionsCache = new WeakMap<MarkdownExtensions, ChatMarkdownWebExtensions>();

function toWebExtensions(extensions: MarkdownExtensions): ChatMarkdownWebExtensions {
  const existing = webExtensionsCache.get(extensions);
  if (existing) return existing;

  const { changeRequest, githubEmoji } = extensions;
  const hooks =
    changeRequest || githubEmoji
      ? {
          ...(githubEmoji ? { expandEmoji: expandGithubEmojiAliases } : {}),
          ...(changeRequest?.autolinks ? { autolinks: changeRequest.autolinks } : {}),
          ...(changeRequest
            ? {
                resolveImageUrl: (src: string) =>
                  resolveChangeRequestMediaUrl(src, changeRequest.repositoryUrl),
              }
            : {}),
        }
      : undefined;

  const mapped: ChatMarkdownWebExtensions = {
    ...(extensions.userMessage !== undefined ? { userMessage: extensions.userMessage } : {}),
    ...(extensions.leadingWhitespace !== undefined
      ? { leadingWhitespace: extensions.leadingWhitespace }
      : {}),
    ...(extensions.inert !== undefined ? { inert: extensions.inert } : {}),
    ...(extensions.preview !== undefined ? { preview: extensions.preview } : {}),
    ...(hooks ? { hooks } : {}),
  };
  webExtensionsCache.set(extensions, mapped);
  return mapped;
}

/** ChatMarkdown's sanitized HAST for `text`, compiled via shared remark/rehype and KaTeX. */
export function renderMarkdownHast(text: string, options: MarkdownHastOptions): Root {
  const { extensions } = options;
  const tree = compileChatMarkdownHast(text, {
    math: options.math,
    breaks: options.breaks,
    escapeHtml: options.escapeHtml,
    insights: options.insights,
    extensions: toWebExtensions(extensions),
  });
  if (extensions.preview) return tree;
  addHeadingIds(tree as never);
  addTextDirection(tree as never);
  groupChipPunctuation(tree as never);
  return tree;
}

import { sanitizeChatHast } from "@exodus/shared/markdownHast";
import { hasHistoryLinks, parseHistoryLinkHref } from "@exodus/shared/historyLinks";
import type { Element, Root } from "hast";

declare module "hast" {
  interface ElementData {
    historyHref?: string;
  }
}

function visitAnchors(node: Root | Element, visit: (anchor: Element) => void) {
  for (const child of node.children) {
    if (child.type !== "element") continue;
    if (child.tagName === "a") visit(child);
    visitAnchors(child, visit);
  }
}

export function sanitizeMarkdownWithHistoryLinks(tree: Root, source: string): Root {
  if (!hasHistoryLinks(source)) return sanitizeChatHast(tree);

  // The shared sanitizer strips the href scheme and preserves parser-owned node data.
  visitAnchors(tree, (anchor) => {
    const { href } = anchor.properties;
    if (typeof href === "string" && parseHistoryLinkHref(href)) {
      anchor.data = { ...anchor.data, historyHref: href };
    }
  });
  const clean = sanitizeChatHast(tree);
  visitAnchors(clean, (anchor) => {
    const href = anchor.data?.historyHref;
    if (typeof href === "string" && parseHistoryLinkHref(href)) {
      anchor.properties.href = href;
      delete anchor.data?.historyHref;
    }
  });
  return clean;
}

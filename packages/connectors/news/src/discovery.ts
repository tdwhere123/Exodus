import { parse, type DefaultTreeAdapterMap } from "parse5";
import { canonicalNewsFeedUrl } from "./definition.ts";
import { sanitizeNewsText } from "./text.ts";

const feedTypes = new Set([
  "application/rss+xml",
  "application/atom+xml",
  "application/feed+json",
  "application/json",
  "application/xml",
  "text/xml",
]);

export function resolveLink(href: string, base: string) {
  const url = URL.parse(href, base);
  if (!url || (base.startsWith("https:") && url.protocol !== "https:")) return undefined;
  return canonicalNewsFeedUrl(url.href);
}

export function staticNewsPage(body: Uint8Array, finalUrl: string) {
  const document = parse(new TextDecoder().decode(body));
  const html = document.childNodes.find((node) => node.nodeName === "html");
  const section = (name: string) =>
    html && "childNodes" in html
      ? html.childNodes.find(
          (node): node is DefaultTreeAdapterMap["element"] =>
            "tagName" in node && node.tagName === name,
        )
      : undefined;
  const head = section("head")?.childNodes ?? [];
  let base = finalUrl;
  for (const node of head) {
    if (!("tagName" in node) || node.tagName !== "base") continue;
    const href = node.attrs.find((attr) => attr.name === "href")?.value;
    const url = href && resolveLink(href, finalUrl);
    if (url) {
      base = url;
      break;
    }
  }
  return { head, base, body: section("body"), finalUrl };
}

/** Only static document metadata declares feeds. Never follow page anchors or execute scripts. */
export function declaredFeeds(body: Uint8Array, finalUrl: string) {
  const page = staticNewsPage(body, finalUrl);
  const { head, base } = page;
  const feeds = new Map<string, string>();
  let incomplete = false;
  for (const node of head) {
    if (!("tagName" in node) || node.tagName !== "link") continue;
    const attrs = new Map(node.attrs.map((attr) => [attr.name, attr.value.trim()]));
    if (!attrs.get("rel")?.toLowerCase().split(/\s+/).includes("alternate")) continue;
    const type = attrs.get("type")?.split(";")[0]?.trim().toLowerCase();
    if (!type || !feedTypes.has(type)) continue;
    const href = attrs.get("href");
    const url = href && resolveLink(href, base);
    if (!url) {
      incomplete = true;
      continue;
    }
    if (feeds.has(url)) continue;
    if (feeds.size === 4) {
      incomplete = true;
      break;
    }
    feeds.set(url, sanitizeNewsText(attrs.get("title") ?? "", 160));
  }
  return { feeds, incomplete, page };
}

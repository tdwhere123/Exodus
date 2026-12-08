import { injectHtmlRenderBootstrap } from "@exodus/shared/htmlRender";

export const MAX_HTML_RENDER_BYTES = 25 * 1024 * 1024;

const DOCUMENT_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "connect-src 'none'",
  "frame-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "object-src 'none'",
].join("; ");

export const HTML_RENDER_RESPONSE_CSP = `${DOCUMENT_CSP}; sandbox allow-scripts`;

// The doctype's closing ">" belongs to this match. Leaving it out folds the following
// meta into the doctype token, and the leftover ">" opens the body before <head>.
const DOCUMENT_START =
  /^(\s*<!doctype\s+html(?:\s[^>]*)?>)(?:\s*<html(?=[\s>])(?:[^"'<>]|"[^"]*"|'[^']*')*>)?(?:\s*<head(?=[\s>])(?:[^"'<>]|"[^"]*"|'[^']*')*>)?/i;

// Pages stored before the doctype match consumed its ">": `<!doctype html<meta…</script>><head>`.
const UNCLOSED_RENDER_DOCTYPE = /^(\s*<!doctype html)<meta\b/i;

const RAW_TEXT_OR_INERT_BLOCK =
  /^<!--[\s\S]*?(?:-->|$)|^<(script|style|textarea|title|xmp|iframe|noembed|noframes|template)\b[\s\S]*?(?:<\/\1\s*>|$)|^<plaintext\b[\s\S]*$/i;

const DANGEROUS_META_HTTP_EQUIV = new Set(["refresh", "content-security-policy"]);

// Block programmatic self-navigation, untrusted anchor clicks, and dynamic refresh/CSP metas.
const NAVIGATION_GUARD_SCRIPT = `(function(){var pd=Event.prototype.preventDefault,sp=Event.prototype.stopImmediatePropagation,initialPageUrl=location.href.split("#")[0];function sameDoc(raw){if(typeof raw!=="string")return false;try{return new URL(raw,document.baseURI).href.split("#")[0]===initialPageUrl;}catch(e){return false;}}function isHttp(raw){if(typeof raw!=="string")return false;try{return /^https?:$/i.test(new URL(raw,document.baseURI).protocol);}catch(e){return false;}}if(window.navigation&&typeof window.navigation.addEventListener==="function"){window.navigation.addEventListener("navigate",function(e){if(!e||!e.destination||typeof e.destination.url!=="string")return;if(!sameDoc(e.destination.url)&&e.cancelable){pd.call(e);}},true);}document.addEventListener("click",function(e){var path=e.composedPath?e.composedPath():[];for(var i=0;i<path.length;i++){var el=path[i];if(!el||!el.tagName)continue;var tag=el.tagName.toLowerCase();if(tag==="a"||tag==="area"){var href=el.getAttribute("href")||el.getAttribute("xlink:href")||(el.getAttributeNS&&el.getAttributeNS("http://www.w3.org/1999/xlink","href"));if(href!==null&&href!==""&&!sameDoc(href)&&(!e.isTrusted||!isHttp(href)||tag==="area"||!el.hasAttribute("href"))){pd.call(e);sp.call(e);}return;}}},true);document.addEventListener("submit",function(e){var f=e.target;if(f&&f.tagName&&f.tagName.toLowerCase()==="form"){var action=f.getAttribute("action");if(action!==null&&action.trim()!==""&&!sameDoc(action)){pd.call(e);}}},true);function stripNode(node){if(!node||node.nodeType!==1)return;var tag=node.tagName&&node.tagName.toLowerCase();if(tag==="base"){node.remove();return;}if(tag==="meta"){var eq=node.getAttribute("http-equiv");if(eq&&/^\\s*(?:refresh|content-security-policy)\\s*$/i.test(eq)){node.remove();return;}}if(node.querySelectorAll){var list=node.querySelectorAll("base,meta[http-equiv]");for(var j=0;j<list.length;j++){var item=list[j];if(item.tagName.toLowerCase()==="base"){item.remove();continue;}var ieq=item.getAttribute("http-equiv");if(ieq&&/^\\s*(?:refresh|content-security-policy)\\s*$/i.test(ieq))item.remove();}}}if(typeof MutationObserver==="function"&&document.documentElement){new MutationObserver(function(muts){for(var i=0;i<muts.length;i++){var m=muts[i];if(m.type==="attributes"){stripNode(m.target);continue;}for(var k=0;k<m.addedNodes.length;k++)stripNode(m.addedNodes[k]);}}).observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:["http-equiv"]});}document.addEventListener("DOMContentLoaded",function(){stripNode(document.documentElement);});try{window.open=function(){return null;};}catch(e){}})();`;

function decodeHtmlCharRefs(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&#(\d+);?/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&(quot|apos|amp|lt|gt);/gi, (_, name: string) => {
      switch (name.toLowerCase()) {
        case "quot":
          return '"';
        case "apos":
          return "'";
        case "amp":
          return "&";
        case "lt":
          return "<";
        case "gt":
          return ">";
        default:
          return "";
      }
    });
}

function scanTagEnd(html: string, start: number): number {
  let quote: '"' | "'" | null = null;
  for (let i = start; i < html.length; i += 1) {
    const ch = html[i]!;
    if (quote !== null) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i + 1;
    }
  }
  return html.length;
}

function isDangerousMetaTag(tagSource: string): boolean {
  const attrs = tagSource.replace(/^<meta\b/i, "").replace(/\/?>$/, "");
  const attrPattern = /([^\s=/>]+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const match of attrs.matchAll(attrPattern)) {
    const rawName = decodeHtmlCharRefs(match[1] ?? "")
      .trim()
      .toLowerCase();
    if (rawName !== "http-equiv") continue;
    const rawValue = match[2] ?? match[3] ?? match[4] ?? "";
    const normalized = decodeHtmlCharRefs(rawValue).trim().toLowerCase();
    if (DANGEROUS_META_HTTP_EQUIV.has(normalized)) {
      return true;
    }
  }
  return false;
}

function stripUnsafeMetaTags(html: string): string {
  const parts: Array<string> = [];
  let cursor = 0;
  while (cursor < html.length) {
    const lt = html.indexOf("<", cursor);
    if (lt === -1) {
      parts.push(html.slice(cursor));
      break;
    }
    if (lt > cursor) {
      parts.push(html.slice(cursor, lt));
    }
    const rest = html.slice(lt);
    const inertMatch = RAW_TEXT_OR_INERT_BLOCK.exec(rest);
    if (inertMatch !== null) {
      parts.push(inertMatch[0]);
      cursor = lt + inertMatch[0].length;
      continue;
    }
    if (/^<(?:meta|base)(?=[\s/>]|$)/i.test(rest)) {
      const end = scanTagEnd(html, lt);
      const tag = html.slice(lt, end);
      if (/^<base\b/i.test(tag) || isDangerousMetaTag(tag)) {
        cursor = end;
        continue;
      }
      parts.push(tag);
      cursor = end;
      continue;
    }
    parts.push("<");
    cursor = lt + 1;
  }
  return parts.join("");
}

export function prepareRenderDocument(html: string): string {
  const document = injectHtmlRenderBootstrap(stripUnsafeMetaTags(html));
  // Only positioning after known opening tags keeps the CSP in the parser's head,
  // before any caller markup can start loading resources or executing scripts.
  const start = DOCUMENT_START.exec(document)?.[0];
  const at = start?.length ?? 0;
  const meta = `<meta http-equiv="Content-Security-Policy" content="${DOCUMENT_CSP}">`;
  const guard = `<script>${NAVIGATION_GUARD_SCRIPT}</script>`;
  return `${start ?? "<!doctype html>"}${meta}${guard}${document.slice(at)}`;
}

/** Null when the document is not the historical unclosed-doctype shape. */
export function repairUnclosedRenderDoctype(html: string): string | null {
  const match = UNCLOSED_RENDER_DOCTYPE.exec(html);
  if (match === null) return null;
  const doctype = match[1] ?? "";
  const closed = `${html.slice(0, doctype.length)}>${html.slice(doctype.length)}`;
  return closed.replace(/<\/script>>(?=\s*<(?:head|html)\b)/i, "</script>");
}

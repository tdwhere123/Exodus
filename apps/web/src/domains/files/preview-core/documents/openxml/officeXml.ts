import { decodeHTMLStrict as decodeEntities } from "entities";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { SaxesParser } from "saxes";
import { PreviewError } from "~/domains/files/preview-core/state/previewFailure";

export const OPEN_XML_MAX_DEPTH = 100;
const OPEN_XML_MAX_NODES = 500_000;
const OPEN_XML_TREE_MAX_NODES = 100_000;
const OPEN_XML_MAX_PART_CHARS = 8 * 1024 * 1024;

export type OpenXmlNode = {
  readonly name: string;
  readonly local: string;
  readonly attrs: Record<string, string>;
  readonly children: OpenXmlNode[];
  readonly text: string;
};

type OrderedXml = { [key: string]: OrderedXml[] | Record<string, string> | string };

const XML_DECLARATION_SCAN =
  /<\?[\s\S]*?(?:\?>|$)|<!\[CDATA\[[\s\S]*?(?:]]>|$)|<!--[\s\S]*?(?:-->|$)|(<!\s*(?:DOCTYPE|ENTITY)\b)/gi;

/** Rejects DOCTYPE/ENTITY declarations outside comments, CDATA, and processing instructions. */
function assertNoXmlDeclarations(source: string): void {
  let declared = false;
  source.replaceAll(XML_DECLARATION_SCAN, (_match, declaration?: string) => {
    if (declaration) declared = true;
    return "";
  });
  if (declared) throw new PreviewError({ code: "xml-invalid" });
}

/** Creates a streaming Saxes parser configured to reject DOCTYPE declarations and XML errors. */
export function createSafeSaxesParser(
  maxDepth = OPEN_XML_MAX_DEPTH,
  maxNodes = OPEN_XML_MAX_NODES,
) {
  const parser = new SaxesParser();
  let depth = 0;
  let nodes = 0;
  parser.on("doctype", () => {
    throw new PreviewError({ code: "xml-invalid" });
  });
  parser.on("error", () => {
    throw new PreviewError({ code: "xml-invalid" });
  });
  parser.on("opentag", () => {
    depth++;
    if (depth > maxDepth) throw new PreviewError({ code: "xml-too-deep" });
    if (++nodes > maxNodes) throw new PreviewError({ code: "xml-too-much-content" });
  });
  parser.on("closetag", () => {
    depth--;
  });
  return parser;
}

/** Validates an OpenXML string with streaming DOCTYPE/XXE, syntax, depth, and node bounds. */
export function validateOpenXml(
  source: string,
  maxDepth = OPEN_XML_MAX_DEPTH,
  maxNodes = OPEN_XML_MAX_NODES,
): void {
  assertNoXmlDeclarations(source);
  const parser = createSafeSaxesParser(maxDepth, maxNodes);
  for (let offset = 0; offset < source.length; offset += 64 * 1024) {
    parser.write(source.slice(offset, offset + 64 * 1024));
  }
  parser.close();
}

/** Parses bounded OpenXML parts (slides, presentation, workbook, rels) into a safe tree. */
export function parseOpenXmlTree(
  source: string,
  maxDepth = OPEN_XML_MAX_DEPTH,
  maxNodes = OPEN_XML_TREE_MAX_NODES,
): OpenXmlNode {
  if (source.length > OPEN_XML_MAX_PART_CHARS) {
    throw new PreviewError({ code: "xml-too-much-content" });
  }
  assertNoXmlDeclarations(source);
  if (XMLValidator.validate(source) !== true) {
    throw new PreviewError({ code: "xml-invalid" });
  }
  const parser = new XMLParser({
    preserveOrder: true,
    ignoreAttributes: false,
    attributeNamePrefix: "",
    processEntities: false,
    trimValues: false,
    parseTagValue: false,
    cdataPropName: "#cdata",
  });
  const ordered = parser.parse(source) as OrderedXml[];
  let count = 0;
  function convert(items: OrderedXml[], depth: number): OpenXmlNode[] {
    if (depth > maxDepth) throw new PreviewError({ code: "xml-too-deep" });
    return items.map((item) => {
      if (++count > maxNodes) throw new PreviewError({ code: "xml-too-much-content" });
      const name = Object.keys(item).find((key) => key !== ":@") ?? "#text";
      const value = item[name];
      if (name === "#cdata") {
        const literal = Array.isArray(value)
          ? value.map((part) => (typeof part["#text"] === "string" ? part["#text"] : "")).join("")
          : "";
        return { name: "#text", local: "#text", attrs: {}, children: [], text: literal };
      }
      const rawAttrs = (item[":@"] ?? {}) as Record<string, string>;
      const attrs: Record<string, string> = {};
      for (const [key, attrValue] of Object.entries(rawAttrs)) {
        if (!name.startsWith("?") && attrValue.includes("<")) {
          throw new PreviewError({ code: "xml-invalid" });
        }
        const decoded = decodeEntities(attrValue);
        attrs[key] = decoded;
        const colon = key.indexOf(":");
        if (colon >= 0) attrs[key.slice(colon + 1)] = decoded;
      }
      const colon = name.indexOf(":");
      const local = colon >= 0 ? name.slice(colon + 1) : name;
      return {
        name,
        local,
        attrs,
        children: Array.isArray(value) ? convert(value, depth + 1) : [],
        text: typeof value === "string" ? decodeEntities(value) : "",
      };
    });
  }
  return {
    name: "root",
    local: "root",
    attrs: {},
    children: convert(ordered, 0),
    text: "",
  };
}

function officeXmlDecoder(bytes: Uint8Array): TextDecoder {
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0x3c && bytes[1] === 0)) {
    return new TextDecoder("utf-16le");
  }
  if ((bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0 && bytes[1] === 0x3c)) {
    return new TextDecoder("utf-16be");
  }
  const declaration = new TextDecoder().decode(bytes.subarray(0, 256));
  const declared = /^<\?xml\s[^?]*\bencoding\s*=\s*["']([^"']+)["']/i.exec(declaration)?.[1];
  if (!declared) return new TextDecoder();
  try {
    return new TextDecoder(declared);
  } catch {
    throw new PreviewError({ code: "xml-invalid" });
  }
}

export function officeXml(bytes: Uint8Array): string {
  // Repacked or parsed XML is normalized to UTF-8 regardless of the source part's encoding.
  return officeXmlDecoder(bytes)
    .decode(bytes)
    .replace(/^(<\?xml\s[^?]*\bencoding\s*=\s*)["'][^"']+["']/i, '$1"UTF-8"');
}

export function resolveOpenXmlTarget(basePart: string, target: string): string | null {
  if (!target || /^(?:[a-z][a-z\d+.-]*:|\/\/|\\)/i.test(target)) return null;
  if (target.startsWith("/")) {
    const trimmed = target.replace(/^\/+/, "");
    return trimmed.split("/").includes("..") ? null : trimmed;
  }
  const parts = basePart.split("/").slice(0, -1);
  for (const segment of target.split(/[?#]/, 1)[0]!.split("/")) {
    if (segment === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else if (segment && segment !== ".") {
      parts.push(segment);
    }
  }
  return parts.join("/");
}

export function decodeXstring(value: string): string {
  return value.replaceAll(
    /_x005[Ff]_(x[\dA-Fa-f]{4}_)|_x([\dA-Fa-f]{4})_/g,
    (_, literal?: string, hex?: string) =>
      literal ? `_${literal}` : String.fromCharCode(Number.parseInt(hex!, 16)),
  );
}

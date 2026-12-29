const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  apos: "'",
  copy: "©",
  gt: ">",
  hellip: "…",
  ldquo: "“",
  lsquo: "‘",
  lt: "<",
  mdash: "—",
  middot: "·",
  nbsp: " ",
  ndash: "–",
  quot: '"',
  rdquo: "”",
  reg: "®",
  rsquo: "’",
  trade: "™",
};

const MENTION_PATTERN =
  /[\p{Sc}@]|(?<=^|\s)\/(?=[^\s/]+(?:\s|$))|(?:t3|exodus)-context(?=:)|exodus_context/giu;

const BLOCK_NAMES = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "noscript",
  "svg",
  "math",
  "template",
]);

function stripBlockElements(value: string): string {
  let result = "";
  let index = 0;
  const lower = value.toLowerCase();
  while (index < value.length) {
    const start = lower.indexOf("<", index);
    if (start === -1) {
      result += value.slice(index);
      break;
    }
    const nameMatch = /^\s*\/?\s*([a-z]+)/i.exec(value.slice(start + 1, start + 32));
    const name = nameMatch?.[1]?.toLowerCase();
    if (name === undefined || !BLOCK_NAMES.has(name)) {
      result += value.slice(index, start + 1);
      index = start + 1;
      continue;
    }
    result += value.slice(index, start);
    const close = `</${name}`;
    const closeAt = lower.indexOf(close, start + name.length);
    if (closeAt === -1) return result;
    const end = lower.indexOf(">", closeAt);
    index = end === -1 ? value.length : end + 1;
  }
  return result;
}

function stripComments(value: string): string {
  let result = "";
  let index = 0;
  while (index < value.length) {
    const start = value.indexOf("<!--", index);
    if (start === -1) {
      result += value.slice(index);
      break;
    }
    result += value.slice(index, start);
    const end = value.indexOf("-->", start + 4);
    index = end === -1 ? value.length : end + 3;
  }
  return result;
}

function stripTags(value: string): string {
  let result = "";
  let index = 0;
  while (index < value.length) {
    const start = value.indexOf("<", index);
    if (start === -1) {
      result += value.slice(index);
      break;
    }
    result += value.slice(index, start);
    const tail = value.slice(start + 1, start + 80);
    if (!/^\s*\/?\s*[A-Za-z!]/.test(tail)) {
      result += "<";
      index = start + 1;
      continue;
    }
    const end = value.indexOf(">", start + 1);
    if (end === -1 || end - start > 400) {
      result += "<";
      index = start + 1;
      continue;
    }
    index = end + 1;
  }
  return result;
}

function decodeHtmlEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]+);/gi, (entity, body: string) => {
    if (body.startsWith("#")) {
      const hex = body[1] === "x" || body[1] === "X";
      const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isInteger(code) || code < 0 || code > 0x10_ff_ff) return "";
      if (code >= 0xd8_00 && code <= 0xdf_ff) return "";
      if ((code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127) return "";
      return String.fromCodePoint(code);
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? entity;
  });
}

const WORD_JOINER = "\u2060";

// A quoted fragment may come from the rendered text or from a copy of its safe representation.
export function visibleNewsExcerpt(value: string): string {
  return value.replaceAll(WORD_JOINER, "").replace(/\s+/g, " ").trim();
}

/** Plain text safe to store or show. Scripts, tags, and mention triggers do not survive. */
export function sanitizeNewsText(
  input: string,
  maxLength: number,
  overflow: "clip" | "reject" = "clip",
): string {
  if (overflow === "reject" && input.length > 64_000) return "";
  let text = input.slice(0, 64_000);
  for (let pass = 0; pass < 2; pass += 1) {
    text = stripTags(stripComments(stripBlockElements(text)));
    text = decodeHtmlEntities(text);
  }
  text = stripTags(stripComments(stripBlockElements(text)));
  text = text
    .replace(/\s+/g, " ")
    .trim()
    .replace(MENTION_PATTERN, "$&" + WORD_JOINER);
  if (text.length <= maxLength) return text;
  return overflow === "reject" ? "" : text.slice(0, maxLength).trimEnd();
}

export function safeNewsLink(value: string | undefined): string | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 2_000) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "") return null;
  const canonical = url.toString();
  return canonical.length <= 512 ? canonical : null;
}

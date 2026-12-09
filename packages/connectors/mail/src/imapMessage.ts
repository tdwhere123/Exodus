import * as NodeBuffer from "node:buffer";

export type ImapValue = string | null | ImapValue[];

/** Only parses bounded FETCH attributes, not an IMAP command language. Raw strings are latin1. */
export function fetchAttributes(row: string): Map<string, ImapValue> | null {
  const start = /^\* [1-9]\d* FETCH /i.exec(row);
  if (!start) return null;
  let i = start[0].length,
    count = 0;
  const bad = (): never => {
    throw new Error("Invalid IMAP metadata");
  };
  const parse = (depth: number): ImapValue => {
    if (++count > 4096 || depth > 24 || i >= row.length) return bad();
    if (row[i] === "(") {
      i++;
      const values: ImapValue[] = [];
      while (i < row.length) {
        if (row[i] === " ") {
          i++;
          continue;
        }
        if (row[i] === ")") {
          i++;
          return values;
        }
        values.push(parse(depth + 1));
      }
      return bad();
    }
    if (row[i] === '"') {
      let out = "";
      i++;
      while (i < row.length) {
        const c = row[i++]!;
        if (c === '"') return out;
        if (c === "\\") {
          if (i >= row.length) return bad();
          out += row[i++]!;
        } else out += c;
      }
      return bad();
    }
    if (row[i] === "{") {
      const literal = /^\{(\d{1,6})\}\r\n/.exec(row.slice(i, i + 12));
      if (!literal) return bad();
      i += literal[0].length;
      const length = Number(literal[1]);
      if (i + length > row.length) return bad();
      const value = row.slice(i, i + length);
      i += length;
      return value;
    }
    const begin = i;
    while (i < row.length && !/[ ()\r\n]/.test(row[i]!)) {
      if (row[i] === "[") {
        const end = row.indexOf("]", i + 1);
        if (end < 0) return bad();
        i = end;
      }
      i++;
    }
    if (begin === i) return bad();
    const value = row.slice(begin, i);
    return value.toUpperCase() === "NIL" ? null : value;
  };
  const values = parse(0);
  if (i !== row.length || !Array.isArray(values) || values.length % 2 !== 0) return bad();
  const entries = new Map<string, ImapValue>();
  for (let j = 0; j < values.length; j += 2) {
    const key = values[j];
    if (typeof key !== "string" || entries.has(key.toUpperCase())) return bad();
    entries.set(key.toUpperCase(), values[j + 1]!);
  }
  return entries;
}

const str = (v: ImapValue | undefined): string => (typeof v === "string" ? v : "");
const clean = (s: string, limit: number) =>
  s
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, limit);
function decodePart(raw: string, encoding: string, charset = "utf-8"): string {
  let bytes: NodeBuffer.Buffer;
  switch (encoding.toLowerCase()) {
    case "base64":
      bytes = NodeBuffer.Buffer.from(raw, "base64");
      break;
    case "quoted-printable":
      bytes = NodeBuffer.Buffer.from(
        raw
          .replace(/=\r?\n/g, "")
          .replace(/=([0-9a-f]{2})/gi, (_x, s: string) => String.fromCharCode(parseInt(s, 16))),
        "latin1",
      );
      break;
    case "7bit":
    case "8bit":
    case "binary":
    case "":
      bytes = NodeBuffer.Buffer.from(raw, "latin1");
      break;
    default:
      return "";
  }
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return "";
  }
}
const header = (raw: string, limit: number) =>
  clean(
    raw
      .slice(0, 4096)
      .replace(/(\?=)[ \t\r\n]+(?==\?)/g, "$1")
      .replace(
        /=\?([^?\s]{1,40})\?([bq])\?([^?]{1,2048})\?=/gi,
        (_x, charset: string, method: string, value: string) =>
          method.toLowerCase() === "b"
            ? decodePart(value, "base64", charset)
            : decodePart(value.replace(/_/g, " "), "quoted-printable", charset),
      ),
    limit,
  );
function param(values: ImapValue | undefined, key: string): string {
  if (!Array.isArray(values)) return "";
  for (let i = 0; i + 1 < values.length; i += 2)
    if (str(values[i]).toLowerCase() === key) return str(values[i + 1]);
  return "";
}
type Preview = { section: string; charset: string; encoding: string };
function content(structure: ImapValue) {
  let preview: Preview | null = null;
  const attachments: { name: string; mimeType: string; bytes: number | null }[] = [];
  function walk(v: ImapValue, section: string, depth: number) {
    if (!Array.isArray(v) || depth > 12) return;
    if (Array.isArray(v[0])) {
      const kids = v.findIndex((x) => !Array.isArray(x));
      if (kids <= 0) return;
      const disposition = v[kids + 2];
      if (Array.isArray(disposition) && str(disposition[0]).toLowerCase() === "attachment") {
        if (attachments.length < 16)
          attachments.push({
            name: header(param(disposition[1], "filename"), 160),
            mimeType: "multipart/" + clean(str(v[kids]).toLowerCase(), 64),
            bytes: null,
          });
        return;
      }
      for (let i = 0; i < kids; i++)
        walk(v[i]!, section ? section + "." + (i + 1) : String(i + 1), depth + 1);
      return;
    }
    const type = str(v[0]).toLowerCase(),
      subtype = str(v[1]).toLowerCase();
    const mimeType = clean(type + "/" + subtype, 96);
    const disposition =
      v[type === "text" ? 9 : type === "message" && subtype === "rfc822" ? 11 : 8];
    const disp = Array.isArray(disposition) ? str(disposition[0]).toLowerCase() : "";
    const name =
      (Array.isArray(disposition) && param(disposition[1], "filename")) || param(v[2], "name");
    if (name || disp === "attachment" || type === "message") {
      if (attachments.length < 16)
        attachments.push({
          name: header(name, 160),
          mimeType,
          bytes: /^\d{1,15}$/.test(str(v[6])) ? Number(v[6]) : null,
        });
    } else if (!preview && mimeType === "text/plain") {
      preview = {
        section: section || "1",
        charset: param(v[2], "charset") || "us-ascii",
        encoding: str(v[5]),
      };
    }
  }
  walk(structure, "", 0);
  return { preview: preview as Preview | null, attachments };
}

export function messageMetadata(fields: Map<string, ImapValue>, uid: number) {
  const env = fields.get("ENVELOPE"),
    body = fields.get("BODYSTRUCTURE");
  if (
    str(fields.get("UID")) !== String(uid) ||
    !Array.isArray(env) ||
    env.length < 10 ||
    !Array.isArray(body)
  )
    throw new Error("Incomplete IMAP metadata");
  const from = Array.isArray(env[2]) && Array.isArray(env[2][0]) ? env[2][0] : [];
  const email = from[2] && from[3] ? header(str(from[2]) + "@" + str(from[3]), 254) : "";
  const refs = str(fields.get("BODY[HEADER.FIELDS (REFERENCES)]<0>"));
  const root = /(?:^|\r\n)References:[ \t]*(?:\r\n[ \t]+)?(<[^<>\s]{1,253}>)/i.exec(refs)?.[1];
  const { preview, attachments } = content(body);
  const stamp = Date.parse(str(fields.get("INTERNALDATE")) || str(env[0]));
  return {
    preview,
    message: {
      uid,
      messageId: header(str(env[9]), 256),
      threadId: header(root || str(env[8]) || str(env[9]), 256),
      timeMs: Number.isFinite(stamp) ? stamp : null,
      sender: email || header(str(from[0]), 254),
      subject: header(str(env[1]), 220),
      attachments,
      text: "",
    },
  };
}

export const previewText = (wire: string, p: Preview) =>
  clean(decodePart(wire.slice(0, 4096), p.encoding, p.charset), 1000);

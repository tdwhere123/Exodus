import { PortableDocument, type DocumentTransfer } from "@exodus/contracts/content";
import { parseUniqueJson } from "@exodus/observation-core/documentProgram";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { convertBytes, probeConverters } from "./FormatConversion.ts";
import { markdownToHtml } from "./textFormats.ts";

const limit = 4 * 1024 * 1024;
const decode = Schema.decodeUnknownSync(PortableDocument);
const encode = Schema.encodeEffect(Schema.fromJsonString(PortableDocument));
const invalid = { kind: "invalid" } as const;
function resources(document: PortableDocument) {
  const names = new Set<string>();
  for (const { name, base64 } of document.resources) {
    const key = name.toLowerCase();
    if (names.has(key) || Buffer.from(base64, "base64").toString("base64") !== base64) return false;
    names.add(key);
  }
  return !document.markdown.includes("\0") && document.markdown.isWellFormed();
}

// Static output is derived only from portable values, never from a live view or a host path.
function staticContent(document: PortableDocument, html: boolean) {
  return [
    html ? markdownToHtml(document.markdown) : document.markdown,
    ...document.views.map(({ kind, values }) => {
      if (kind === "table") {
        if (html) {
          const rows = values.map((value, i) => `<tr><td>${i + 1}</td><td>${value}</td></tr>`);
          return `<table><thead><tr><th>#</th><th>Value</th></tr></thead><tbody>${rows.join("")}</tbody></table>`;
        }
        return [
          "| # | Value |",
          "| --- | ---: |",
          ...values.map((value, i) => `| ${i + 1} | ${value} |`),
        ].join("\n");
      }
      const scale = Math.max(1, ...values.map(Math.abs));
      const bars = values
        .map((value) => `${"█".repeat(Math.round((Math.abs(value) / scale) * 24))} ${value}`)
        .join("\n");
      return html ? `<pre>${bars}</pre>` : `~~~text\n${bars}\n~~~`;
    }),
  ].join("\n\n");
}

const transfer = Effect.fn("DocumentTransfer.transfer")(function* (input: DocumentTransfer) {
  if (input.action === "unpack") {
    if (Buffer.byteLength(input.json) > limit) return invalid;
    const document = yield* Effect.try({
      try: () => decode(parseUniqueJson(input.json)),
      catch: () => invalid,
    }).pipe(Effect.orElseSucceed(() => null));
    if (!document || !resources(document)) return invalid;
    return { kind: "unpacked", document } as const;
  }
  const { document, format } = input;
  const json = yield* encode(document);
  if (Buffer.byteLength(json) > limit || !resources(document)) return invalid;
  const names = new Set(document.resources.map((r) => r.name));
  const missing = new Set<string>();
  for (const match of document.markdown.matchAll(/!?\[[^\]\n]*\]\(([^)\n]+)\)/gu)) {
    const ref = match[1]!.trim();
    if (!/^(?:https?:|#|mailto:)/iu.test(ref) && !names.has(ref)) missing.add(ref);
  }
  const degraded: string[] = [];
  if (format !== "package" && document.views.length) degraded.push("static_views");
  if (format !== "package" && format !== "markdown" && names.size)
    degraded.push("separate_resources");
  const required: ("chrome" | "pandoc")[] = [];
  const tool = format === "pdf" ? "chrome" : format === "docx" ? "pandoc" : null;
  if (tool && !(yield* probeConverters()).tools.some((t) => t.tool === tool && t.available))
    required.push(tool);
  const report = { missing: [...missing], degraded, required };
  if (input.action === "preflight" || required.length || missing.size)
    return { kind: "preflight", ...report } as const;
  let body: Buffer;
  let name: string;
  if (format === "package") {
    body = Buffer.from(json);
    name = "document.exodus.json";
  } else if (format === "markdown") {
    body = Buffer.from(staticContent(document, false));
    name = "document.md";
  } else {
    // Pandoc receives escaped, static HTML. Raw Markdown can request arbitrary local includes.
    const html = Buffer.from(
      `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'"><body>${staticContent(document, true)}</body>`,
    );
    body =
      format === "html"
        ? html
        : (yield* convertBytes({ from: "html", to: format, bytes: html })).body;
    name = "document." + format;
  }
  if (body.length > limit) return invalid;
  return {
    kind: "exported",
    ...report,
    files: [
      { name, base64: body.toString("base64") },
      ...(format === "package" ? [] : document.resources),
    ],
  } as const;
});

export const transferDocument = Effect.fn("DocumentTransfer.perform")(function* (
  input: DocumentTransfer,
) {
  return yield* transfer(input).pipe(Effect.orElseSucceed(() => ({ kind: "failed" }) as const));
});

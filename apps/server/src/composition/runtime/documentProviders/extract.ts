import type { DocumentExtension } from "@exodus/observation-core/extension";

/** Plain text and Markdown heading labels, with no linked content resolution. */
export const extractDocument: DocumentExtension<{ format: "text" | "markdown" }> = {
  apiVersion: 1,
  id: "exodus.document.extract",
  version: "1.0.0",
  provides: { name: "document.extract", major: 1 },
  input: "document",
  configure(raw) {
    if (
      raw &&
      typeof raw === "object" &&
      "format" in raw &&
      (raw.format === "text" || raw.format === "markdown")
    ) {
      return { format: raw.format };
    }
    throw new TypeError("Expected text or markdown");
  },
  activate:
    ({ format }) =>
    (text) =>
      format === "markdown" ? text.replace(/^#{1,6}[ \t]+/gm, "") : text,
};

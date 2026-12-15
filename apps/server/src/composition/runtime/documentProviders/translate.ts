import type { DocumentExtension } from "@exodus/observation-core/extension";

/** Offline word translation. Unknown terms and punctuation are preserved. */
export const translateDocument: DocumentExtension<{ glossary: Record<string, string> }> = {
  apiVersion: 1,
  id: "exodus.document.translate",
  version: "1.0.0",
  provides: { name: "document.translate", major: 1 },
  input: { name: "document.extract", major: 1 },
  configure(raw) {
    if (
      !raw ||
      typeof raw !== "object" ||
      !("glossary" in raw) ||
      !raw.glossary ||
      typeof raw.glossary !== "object" ||
      Array.isArray(raw.glossary)
    ) {
      throw new TypeError("Expected a translation glossary");
    }
    const glossary: Record<string, string> = {};
    for (const [word, translation] of Object.entries(raw.glossary)) {
      if (!/^\p{L}+$/u.test(word) || typeof translation !== "string" || !translation) {
        throw new TypeError("Expected a single word and its translation");
      }
      glossary[word] = translation;
    }
    return { glossary };
  },
  activate:
    ({ glossary }) =>
    (text) =>
      text.replace(/\p{L}+/gu, (word) => (Object.hasOwn(glossary, word) ? glossary[word]! : word)),
};

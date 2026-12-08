import { allowsLegacyTextPreview, decodeReadOnlyText } from "@exodus/shared/filePreview";

export const decodeReviewContents = (path: string, bytes: Uint8Array) =>
  decodeReadOnlyText(bytes, { allowLegacy: allowsLegacyTextPreview(path), preserveBOM: true }).text;

/** A patch can mix UTF-8 metadata, UTF-8 files and legacy files. Never decode it wholesale as GBK. */
export function decodeReviewPatch(bytes: Uint8Array, truncated: boolean): string {
  const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  try {
    return utf8.decode(bytes, { stream: truncated });
  } catch {
    // Legacy text is accepted only inside the corresponding text file's hunks.
  }
  const plain = new TextDecoder("utf-8", { ignoreBOM: true });
  const output: string[] = [];
  let oldAllows = false;
  let newAllows = false;
  let inHunk = false;
  let start = 0;
  for (let i = 0; i <= bytes.length; i++) {
    const separator = bytes[i];
    if (i !== bytes.length && separator !== 10 && separator !== 0) continue;
    const record = bytes.subarray(start, i);
    const first = record[0];
    const content = inHunk && (first === 32 || first === 43 || first === 45);
    let line: string;
    if (content) {
      try {
        line = decodeReadOnlyText(record, {
          allowLegacy: first === 43 ? newAllows : first === 45 ? oldAllows : oldAllows || newAllows,
          preserveBOM: true,
          truncated: truncated && i === bytes.length,
        }).text;
      } catch {
        // Preserve the hunk shape, not arbitrary bytes as fake source code.
        line = String.fromCharCode(first!) + "[non-text data]";
      }
    } else {
      line = plain.decode(record);
      if (line.startsWith("diff --git ")) {
        oldAllows = newAllows = inHunk = false;
      } else if (line.startsWith("--- ") || line.startsWith("+++ ")) {
        // Git quotes non-ASCII paths and appends tabs to some unquoted paths.
        const path = line.slice(4).split("\t", 1)[0]!.replace(/^"|"$/g, "");
        if (line.startsWith("--- ")) oldAllows = allowsLegacyTextPreview(path);
        else newAllows = allowsLegacyTextPreview(path);
      } else if (line.startsWith("@@ ")) inHunk = true;
    }
    output.push(line);
    if (separator !== undefined) output.push(String.fromCharCode(separator));
    start = i + 1;
  }
  return output.join("");
}

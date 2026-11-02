import { createHash } from "node:crypto";

/** Stable content hash for skill package bytes (hex sha256). */
export function hashSkillContent(parts: ReadonlyArray<Uint8Array | string>): string {
  const h = createHash("sha256");
  for (const part of parts) {
    if (typeof part === "string") {
      h.update(part, "utf8");
    } else {
      h.update(part);
    }
    h.update("\0");
  }
  return h.digest("hex");
}

// @effect-diagnostics nodeBuiltinImport:off -- portable directory names for user files.
import * as NodeCrypto from "node:crypto";
import type { BotId } from "@exodus/contracts/protocol/identity";

export function documentDirectory(owner: BotId) {
  const stable = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(owner)
    ? owner
    : "id-" + NodeCrypto.createHash("sha256").update(owner).digest("hex");
  return `documents/${stable}`;
}

export const validDocumentName = (name: string) =>
  name.length > 0 &&
  name === name.trim() &&
  !name.endsWith(".") &&
  !/[<>:"/\\|?*]/.test(name) &&
  !Array.from(name).some((c) => c.charCodeAt(0) < 32) &&
  !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) &&
  !/^\.git$/i.test(name) &&
  Buffer.byteLength(name) <= 255;

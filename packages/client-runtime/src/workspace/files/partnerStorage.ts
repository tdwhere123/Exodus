import type { BotId } from "@exodus/contracts/protocol/identity";
import type { WorkbenchDocument } from "@exodus/contracts/workspace";

// Inventory includes trash until physical removal. Count each managed file only at its owner.
export function partnerStorage(documents: readonly WorkbenchDocument[]) {
  const totals = new Map<BotId, { bytes: number; incomplete: boolean }>();
  for (const file of documents) {
    if (file.projectId !== null) continue;
    const total = totals.get(file.ownerBotId) ?? { bytes: 0, incomplete: false };
    if (file.byteSize == null) total.incomplete = true;
    else total.bytes += file.byteSize;
    totals.set(file.ownerBotId, total);
  }
  return totals;
}

import { existsSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { ErrorCode } from "@exodus/contracts";

export type GlobalStopDoc = {
  stopped: true;
  at: string;
  reason: string;
};

export type StopState =
  | { stopped: false }
  | { stopped: true; doc: GlobalStopDoc };

export type StopWriteResult =
  | { ok: true; doc: GlobalStopDoc }
  | { ok: false; code: typeof ErrorCode.STORAGE_UNAVAILABLE; detail: string };

/**
 * Persistent global stop flag. Must be read before restoring schedule / opening
 * writable service paths. Survives process restart.
 */
export function readGlobalStop(filePath: string): StopState {
  if (!existsSync(filePath)) {
    return { stopped: false };
  }
  try {
    const raw = readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<GlobalStopDoc>;
    if (parsed.stopped === true && typeof parsed.at === "string" && typeof parsed.reason === "string") {
      return {
        stopped: true,
        doc: { stopped: true, at: parsed.at, reason: parsed.reason },
      };
    }
    // Unparseable-but-present file: treat as stopped (fail closed for safety).
    return {
      stopped: true,
      doc: {
        stopped: true,
        at: new Date().toISOString(),
        reason: "unreadable-or-invalid-stop-file",
      },
    };
  } catch {
    return {
      stopped: true,
      doc: {
        stopped: true,
        at: new Date().toISOString(),
        reason: "unreadable-or-invalid-stop-file",
      },
    };
  }
}

export function writeGlobalStop(filePath: string, reason: string): StopWriteResult {
  const doc: GlobalStopDoc = {
    stopped: true,
    at: new Date().toISOString(),
    reason: reason || "controlled-stop",
  };
  try {
    writeFileSync(filePath, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
    return { ok: true, doc };
  } catch (err) {
    return {
      ok: false,
      code: ErrorCode.STORAGE_UNAVAILABLE,
      detail: `failed to write stop state: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export function clearGlobalStop(filePath: string): StopWriteResult | { ok: true; cleared: true } {
  if (!existsSync(filePath)) {
    return { ok: true, cleared: true };
  }
  try {
    unlinkSync(filePath);
    return { ok: true, cleared: true };
  } catch (err) {
    return {
      ok: false,
      code: ErrorCode.STORAGE_UNAVAILABLE,
      detail: `failed to clear stop state: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

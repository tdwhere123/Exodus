import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { ErrorCode } from "@exodus/contracts";

/** Semantic data-format version for this Profile layout. Bump only with migrations. */
export const PROFILE_DATA_VERSION = 1;

export const PROFILE_KIND = "exodus-profile" as const;

export type DataVersionDoc = {
  kind: typeof PROFILE_KIND;
  version: number;
};

export type DataVersionStatus =
  | { ok: true; doc: DataVersionDoc }
  | {
      ok: false;
      code: typeof ErrorCode.STORAGE_UNAVAILABLE | typeof ErrorCode.RUNTIME_INCOMPATIBLE;
      reason: "missing" | "corrupt" | "incompatible";
      detail: string;
    };

export function parseDataVersion(raw: string): DataVersionStatus {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      ok: false,
      code: ErrorCode.STORAGE_UNAVAILABLE,
      reason: "corrupt",
      detail: "data-version.json is not valid JSON",
    };
  }
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    (parsed as { kind?: unknown }).kind !== PROFILE_KIND ||
    typeof (parsed as { version?: unknown }).version !== "number" ||
    !Number.isInteger((parsed as { version: number }).version)
  ) {
    return {
      ok: false,
      code: ErrorCode.STORAGE_UNAVAILABLE,
      reason: "corrupt",
      detail: "data-version.json missing kind/version fields",
    };
  }
  const version = (parsed as { version: number }).version;
  if (version !== PROFILE_DATA_VERSION) {
    return {
      ok: false,
      code: ErrorCode.RUNTIME_INCOMPATIBLE,
      reason: "incompatible",
      detail: `data-version ${version} incompatible with runtime ${PROFILE_DATA_VERSION}`,
    };
  }
  return { ok: true, doc: { kind: PROFILE_KIND, version } };
}

export function readDataVersionFile(filePath: string): DataVersionStatus {
  if (!existsSync(filePath)) {
    return {
      ok: false,
      code: ErrorCode.STORAGE_UNAVAILABLE,
      reason: "missing",
      detail: `missing ${filePath}`,
    };
  }
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch (err) {
    return {
      ok: false,
      code: ErrorCode.STORAGE_UNAVAILABLE,
      reason: "corrupt",
      detail: `unreadable data-version: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  return parseDataVersion(raw);
}

/** Explicit init only — never call from open/bootstrap on missing/corrupt paths. */
export function writeDataVersionFile(filePath: string): DataVersionDoc {
  const doc: DataVersionDoc = { kind: PROFILE_KIND, version: PROFILE_DATA_VERSION };
  writeFileSync(filePath, `${JSON.stringify(doc, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
  return doc;
}

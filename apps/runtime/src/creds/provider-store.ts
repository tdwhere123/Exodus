import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { ErrorCode } from "@exodus/contracts";

export type ModelPriceFields = {
  /** Unit price; null/absent means unknown — display via formatModelPrice. */
  inputPricePerMTok?: number | null;
  outputPricePerMTok?: number | null;
};

export type ProviderModelMeta = {
  id: string;
  displayName?: string;
} & ModelPriceFields;

export type ProviderConfig = {
  id: string;
  kind: string;
  displayName: string;
  baseUrl: string;
  /** Models metadata only; never includes API keys. */
  models: ProviderModelMeta[];
  enabled: boolean;
};

export type ProvidersDoc = {
  version: 1;
  providers: ProviderConfig[];
};

export type ProviderStoreResult<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      code: typeof ErrorCode.STORAGE_UNAVAILABLE | typeof ErrorCode.VALIDATION | typeof ErrorCode.NOT_FOUND | typeof ErrorCode.REVISION_CONFLICT;
      detail: string;
    };

function emptyDoc(): ProvidersDoc {
  return { version: 1, providers: [] };
}

function isModelMeta(m: unknown): m is ProviderModelMeta {
  if (m === null || typeof m !== "object" || Array.isArray(m)) return false;
  const o = m as Record<string, unknown>;
  return typeof o.id === "string" && o.id.length > 0;
}

function isProviderConfig(p: unknown): p is ProviderConfig {
  if (p === null || typeof p !== "object" || Array.isArray(p)) return false;
  const o = p as Record<string, unknown>;
  return (
    typeof o.id === "string" &&
    o.id.length > 0 &&
    typeof o.kind === "string" &&
    typeof o.displayName === "string" &&
    typeof o.baseUrl === "string" &&
    Array.isArray(o.models) &&
    o.models.every(isModelMeta) &&
    typeof o.enabled === "boolean"
  );
}

function parseDoc(raw: string): ProviderStoreResult<ProvidersDoc> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, code: ErrorCode.STORAGE_UNAVAILABLE, detail: "providers.json is not valid JSON" };
  }
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    (parsed as { version?: unknown }).version !== 1 ||
    !Array.isArray((parsed as { providers?: unknown }).providers)
  ) {
    return { ok: false, code: ErrorCode.STORAGE_UNAVAILABLE, detail: "providers.json schema invalid" };
  }
  const providers = (parsed as { providers: unknown[] }).providers;
  if (!providers.every(isProviderConfig)) {
    return { ok: false, code: ErrorCode.STORAGE_UNAVAILABLE, detail: "providers.json contains invalid entries" };
  }
  return { ok: true, value: { version: 1, providers } };
}

export function readProviders(configPath: string): ProviderStoreResult<ProvidersDoc> {
  if (!existsSync(configPath)) return { ok: true, value: emptyDoc() };
  try {
    return parseDoc(readFileSync(configPath, "utf8"));
  } catch (err) {
    return {
      ok: false,
      code: ErrorCode.STORAGE_UNAVAILABLE,
      detail: `unreadable providers.json: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

function writeDoc(configPath: string, doc: ProvidersDoc): ProviderStoreResult<void> {
  const tmp = `${configPath}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
    renameSync(tmp, configPath);
    return { ok: true, value: undefined };
  } catch (err) {
    return {
      ok: false,
      code: ErrorCode.STORAGE_UNAVAILABLE,
      detail: `failed to write providers.json: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export type UpsertProviderInput = {
  id: string;
  kind: string;
  displayName: string;
  baseUrl: string;
  models?: ProviderModelMeta[];
  enabled?: boolean;
};

export function upsertProvider(
  configPath: string,
  input: UpsertProviderInput,
): ProviderStoreResult<ProviderConfig> {
  const id = input.id.trim();
  if (!id) return { ok: false, code: ErrorCode.VALIDATION, detail: "provider id required" };
  if (!input.kind.trim()) return { ok: false, code: ErrorCode.VALIDATION, detail: "provider kind required" };
  if (!input.baseUrl.trim()) return { ok: false, code: ErrorCode.VALIDATION, detail: "baseUrl required" };
  try {
    // Reject obviously non-URL values without fetching.
    new URL(input.baseUrl);
  } catch {
    return { ok: false, code: ErrorCode.VALIDATION, detail: "baseUrl must be an absolute URL" };
  }

  const current = readProviders(configPath);
  if (!current.ok) return current;

  const entry: ProviderConfig = {
    id,
    kind: input.kind.trim(),
    displayName: input.displayName.trim() || id,
    baseUrl: input.baseUrl.trim().replace(/\/$/, ""),
    models: input.models ?? [],
    enabled: input.enabled ?? true,
  };

  const others = current.value.providers.filter((p) => p.id !== id);
  const next: ProvidersDoc = { version: 1, providers: [...others, entry] };
  const written = writeDoc(configPath, next);
  if (!written.ok) return written;
  return { ok: true, value: entry };
}

export function listProviders(configPath: string): ProviderStoreResult<ProviderConfig[]> {
  const doc = readProviders(configPath);
  if (!doc.ok) return doc;
  return { ok: true, value: doc.value.providers };
}

export function getProvider(configPath: string, id: string): ProviderStoreResult<ProviderConfig> {
  const listed = listProviders(configPath);
  if (!listed.ok) return listed;
  const found = listed.value.find((p) => p.id === id);
  if (!found) return { ok: false, code: ErrorCode.NOT_FOUND, detail: `provider not found: ${id}` };
  return { ok: true, value: found };
}

export function deleteProvider(configPath: string, id: string): ProviderStoreResult<void> {
  const current = readProviders(configPath);
  if (!current.ok) return current;
  if (!current.value.providers.some((p) => p.id === id)) {
    return { ok: false, code: ErrorCode.NOT_FOUND, detail: `provider not found: ${id}` };
  }
  const next: ProvidersDoc = {
    version: 1,
    providers: current.value.providers.filter((p) => p.id !== id),
  };
  return writeDoc(configPath, next);
}

/** Public DTO: never includes secrets. */
export function toPublicProvider(p: ProviderConfig): ProviderConfig {
  return {
    id: p.id,
    kind: p.kind,
    displayName: p.displayName,
    baseUrl: p.baseUrl,
    models: p.models.map((m) => ({
      id: m.id,
      ...(m.displayName !== undefined ? { displayName: m.displayName } : {}),
      inputPricePerMTok: m.inputPricePerMTok ?? null,
      outputPricePerMTok: m.outputPricePerMTok ?? null,
    })),
    enabled: p.enabled,
  };
}

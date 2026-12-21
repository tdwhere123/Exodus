import type { UsageProviderKind } from "@exodus/contracts/execution";
import type {
  TranscriptUsageFormat,
  UsageRecord,
  UsageSpeed,
} from "@exodus/provider-core/server/usage";
import * as Schema from "effect/Schema";

import { mergeUsageCopies } from "./usageAggregation.ts";
import { GUARD_LENGTH, type TranscriptParsePosition } from "./usageTranscriptReader.ts";

const USAGE_SCAN_CACHE_VERSION = 18 as const;
const SPEED_COMPATIBLE_SINCE_VERSION = 4;

/**
 * An older server sharing that directory cannot read a newer cache and would
 * replace it, dropping saved usage for deleted transcripts. Separate files keep
 * the newer one; older files are removed once it is saved.
 */
export const SCAN_CACHE_FILE_NAME = "usage-scan-cache-v18.json";
export const LEGACY_SCAN_CACHE_FILE_NAMES = [
  "usage-scan-cache-v17.json",
  "usage-scan-cache-v16.json",
  "usage-scan-cache-v15.json",
  "usage-scan-cache-v14.json",
  "usage-scan-cache-v13.json",
  "usage-scan-cache-v12.json",
  "usage-scan-cache-v11.json",
  "usage-scan-cache-v10.json",
  "usage-scan-cache-v9.json",
  "usage-scan-cache-v8.json",
  "usage-scan-cache-v7.json",
  "usage-scan-cache-v6.json",
  "usage-scan-cache-v5.json",
  "usage-scan-cache.json",
] as const;

const SPEEDS: readonly UsageSpeed[] = ["standard", "fast", "ultrafast"];

export interface CachedFile {
  readonly size: number;
  readonly mtimeMs: number;
  readonly provider: UsageProviderKind;
  readonly records: readonly UsageRecord[];
  /** Unterminated tail records stay separate because incremental parsing rereads them. */
  readonly tailRecords: readonly UsageRecord[];
  /** Whole-file timestamps, including diagnostics from the tentative tail. */
  readonly malformedRecords: readonly number[];
  readonly position: TranscriptParsePosition;
}

export type ScanCache = Map<string, CachedFile>;

type SerializedRecord = readonly [
  timestampMs: number,
  modelIndex: number,
  sessionIndex: number,
  uncachedInputTokens: number,
  cachedInputTokens: number,
  cacheCreationTokens: number,
  outputTokens: number,
  reasoningTokens: number,
  dedupeKey: string | null,
  reportedCostUsd: number | null,
  speed: number,
  rateModelIndex?: number | null,
  unresolvedServiceTierTurnId?: string | null,
  cacheCreation1hTokens?: number,
  incomplete?: true,
];

interface SerializedFile {
  readonly s: number;
  readonly m: number;
  readonly p: UsageProviderKind;
  readonly r: readonly SerializedRecord[];
  readonly t: readonly SerializedRecord[];
  readonly mr: number;
  readonly mt?: readonly number[];
  readonly o: number;
  readonly gl: number;
  readonly gh: number;
  readonly cs: unknown;
}

interface SerializedCache {
  readonly version: number;
  readonly models: readonly string[];
  readonly sessions: readonly string[];
  readonly files: Readonly<Record<string, SerializedFile>>;
}

interface InternTables {
  readonly models: string[];
  readonly sessions: string[];
  readonly modelIndex: Map<string, number>;
  readonly sessionIndex: Map<string, number>;
}

function makeInternTables(): InternTables {
  return { models: [], sessions: [], modelIndex: new Map(), sessionIndex: new Map() };
}

function intern(table: string[], index: Map<string, number>, value: string): number {
  const existing = index.get(value);
  if (existing !== undefined) return existing;
  const next = table.length;
  table.push(value);
  index.set(value, next);
  return next;
}

function serializeFile(entry: CachedFile, tables: InternTables): SerializedFile {
  const serializeRecord = (record: UsageRecord): SerializedRecord => [
    record.timestampMs,
    intern(tables.models, tables.modelIndex, record.model),
    intern(tables.sessions, tables.sessionIndex, record.sessionId),
    record.totals.uncachedInputTokens,
    record.totals.cachedInputTokens,
    record.totals.cacheCreationTokens,
    record.totals.outputTokens,
    record.totals.reasoningTokens,
    record.dedupeKey,
    record.reportedCostUsd,
    SPEEDS.indexOf(record.speed),
    record.rateModel === undefined
      ? null
      : intern(tables.models, tables.modelIndex, record.rateModel),
    ...(record.incomplete
      ? ([
          record.unresolvedServiceTierTurnId ?? null,
          record.cacheCreation1hTokens ?? 0,
          true,
        ] as const)
      : record.cacheCreation1hTokens !== undefined
        ? ([record.unresolvedServiceTierTurnId ?? null, record.cacheCreation1hTokens] as const)
        : record.unresolvedServiceTierTurnId !== undefined
          ? ([record.unresolvedServiceTierTurnId] as const)
          : ([] as const)),
  ];
  return {
    s: entry.size,
    m: entry.mtimeMs,
    p: entry.provider,
    r: entry.records.map(serializeRecord),
    t: entry.tailRecords.map(serializeRecord),
    mr: entry.malformedRecords.length,
    ...(entry.malformedRecords.length === 0 ? {} : { mt: entry.malformedRecords }),
    o: entry.position.resumeOffset,
    gl: entry.position.guardLength,
    gh: entry.position.guardHash,
    cs: entry.position.state,
  };
}

/** Yields the document in pieces so large caches never become one string; growing intern tables preserve indexes, retaining unused strings until restart. */
export function makeScanCacheWriter(): (
  cache: ScanCache,
  extra: Readonly<Record<string, unknown>>,
) => Iterable<string> {
  const tables = makeInternTables();
  function* encode(entries: readonly (readonly [string, CachedFile])[], extra: object) {
    yield '{"files":{';
    for (const [index, [path, entry]] of entries.entries()) {
      yield `${index === 0 ? "" : ","}${JSON.stringify(path)}:${JSON.stringify(serializeFile(entry, tables))}`;
    }
    // Encoded after the files, which may have added to the intern tables.
    const tail = JSON.stringify({
      ...extra,
      version: USAGE_SCAN_CACHE_VERSION,
      models: tables.models,
      sessions: tables.sessions,
    });
    yield `},${tail.slice(1)}`;
  }
  // Snapshot now: the encoding runs later, while the file is written.
  return (cache, extra) => encode([...cache], extra);
}

function isRecordArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

// The reader uses these bounds for file offsets and a buffer allocation.
function decodeCachedPosition(entry: Partial<SerializedFile>): TranscriptParsePosition | null {
  if (
    typeof entry.o !== "number" ||
    !Number.isSafeInteger(entry.o) ||
    entry.o < 0 ||
    typeof entry.gl !== "number" ||
    !Number.isSafeInteger(entry.gl) ||
    entry.gl < 0 ||
    entry.gl > GUARD_LENGTH ||
    entry.gl > entry.o ||
    typeof entry.gh !== "number" ||
    !Number.isFinite(entry.gh)
  )
    return null;
  return { resumeOffset: entry.o, guardLength: entry.gl, guardHash: entry.gh, state: entry.cs };
}

type RecordTables = Pick<SerializedCache, "models" | "sessions" | "version">;

function validCounters(
  uncached: number,
  cached: number,
  cacheCreation: number,
  output: number,
  reasoning: number,
  cacheCreation1h: number,
) {
  return (
    Number.isFinite(uncached) &&
    Number.isFinite(cached) &&
    Number.isFinite(cacheCreation) &&
    Number.isFinite(output) &&
    Number.isFinite(reasoning) &&
    Number.isFinite(cacheCreation1h)
  );
}

function decodeRecord(
  row: unknown,
  provider: UsageProviderKind,
  { models, sessions, version }: RecordTables,
): UsageRecord | null {
  const legacyPiCounters = version < 18 && provider === "pi";
  if (!isRecordArray(row) || row.length < 11) return null;
  const [
    timestampMs,
    modelIndex,
    sessionIndex,
    uncached,
    cached,
    cacheCreation,
    output,
    reasoning,
    dedupeKey,
    reportedCostUsd,
    speedIndex,
    rateModelIndex,
    unresolvedServiceTierTurnId,
    cacheCreation1h = 0,
    incomplete,
  ] = row as SerializedRecord;
  const speed = typeof speedIndex === "number" ? SPEEDS[speedIndex] : undefined;

  const model = typeof modelIndex === "number" ? models[modelIndex] : undefined;
  const rateModel = typeof rateModelIndex === "number" ? models[rateModelIndex] : undefined;
  if (
    typeof timestampMs !== "number" ||
    !Number.isFinite(timestampMs) ||
    (unresolvedServiceTierTurnId != null && typeof unresolvedServiceTierTurnId !== "string") ||
    (incomplete !== undefined && incomplete !== true) ||
    !validCounters(uncached, cached, cacheCreation, output, reasoning, cacheCreation1h) ||
    model === undefined ||
    (rateModelIndex != null && rateModel === undefined) ||
    speed === undefined
  )
    return null;
  return {
    provider,
    timestampMs,
    model,
    ...(rateModel === undefined ? {} : { rateModel }),
    sessionId: (typeof sessionIndex === "number" ? sessions[sessionIndex] : undefined) ?? "",
    totals: {
      uncachedInputTokens: uncached,
      cachedInputTokens: cached,
      cacheCreationTokens: cacheCreation,
      outputTokens: output,
      reasoningTokens: reasoning,
    },
    ...(cacheCreation1h > 0 ? { cacheCreation1hTokens: cacheCreation1h } : {}),
    ...(incomplete === true || (legacyPiCounters && (uncached === 0 || output === 0))
      ? { incomplete: true }
      : {}),
    reportedCostUsd: typeof reportedCostUsd === "number" ? reportedCostUsd : null,
    speed,
    // Older caches may still store this field; Pi transcripts never emit it.
    ...(version >= 7 && unresolvedServiceTierTurnId != null ? { unresolvedServiceTierTurnId } : {}),
    dedupeKey: typeof dedupeKey !== "string" ? null : dedupeKey,
  };
}

// Reject entire corrupt entries; partial survivors would appear warm and hide usage until the file changes.
const decodeRecords = (
  rows: readonly unknown[],
  provider: UsageProviderKind,
  tables: RecordTables,
): UsageRecord[] | null => {
  const records: UsageRecord[] = [];
  for (const row of rows) {
    const record = decodeRecord(row, provider, tables);
    if (record === null) return null;
    records.push(record);
  }
  return records;
};

function decodeCachedFile(
  raw: unknown,
  tables: RecordTables,
  formats: Parameters<typeof makeStateValidators>[0],
  isValidState: ReturnType<typeof makeStateValidators>,
): CachedFile | null {
  const { version } = tables;
  if (typeof raw !== "object" || raw === null) return null;
  const entry = raw as Partial<SerializedFile>;
  if (typeof entry.s !== "number" || typeof entry.m !== "number") return null;
  if (entry.p === undefined) return null;
  const format = formats.get(entry.p);
  if (format === undefined) return null;
  if (!isRecordArray(entry.r) || !isRecordArray(entry.t)) return null;
  const malformedCount = entry.mr === undefined ? 0 : entry.mr;
  if (!Number.isSafeInteger(malformedCount) || malformedCount < 0) return null;
  const malformedRecords = entry.mt ?? (malformedCount === 0 ? [] : undefined);
  if (
    malformedRecords !== undefined &&
    (!Array.isArray(malformedRecords) ||
      malformedRecords.length !== malformedCount ||
      !malformedRecords.every(Number.isFinite))
  )
    return null;
  // A count saved without dates cannot be limited to a window, so the file re-parses whole.
  const undated = malformedRecords === undefined;
  const position = decodeCachedPosition(entry);
  if (position === null) return null;
  // Keep history for deleted transcripts, but re-parse incompatible reducer state.
  const legacy = format.state !== undefined && version < 6;
  // A corrupt state disqualifies the entry: resuming with it would attach
  // appended usage to the wrong model or replay fork-copied history.
  if (!legacy && position.resumeOffset > 0 && !isValidState.get(entry.p)?.(position.state))
    return null;
  // Older Pi cache positions cannot be resumed with the new counter semantics.
  const resumable = !legacy && !undated && (entry.p !== "pi" || version >= 18);

  const provider = entry.p;
  const records = decodeRecords(entry.r, provider, tables);
  const tailRecords = decodeRecords(entry.t, provider, tables);
  if (records === null || tailRecords === null) return null;

  return {
    size: resumable ? entry.s : -1,
    mtimeMs: entry.m,
    provider,
    records,
    tailRecords,
    malformedRecords: malformedRecords ?? [],
    position: resumable ? position : { resumeOffset: 0, guardLength: 0, guardHash: 0, state: null },
  };
}

export function decodeScanCache(
  document: unknown,
  formats: ReadonlyMap<UsageProviderKind, TranscriptUsageFormat<unknown>>,
): ScanCache {
  const cache: ScanCache = new Map();
  const isValidState = makeStateValidators(formats);
  if (typeof document !== "object" || document === null) return cache;

  const root = document as Partial<SerializedCache>;
  const version = root.version;
  if (
    typeof version !== "number" ||
    version < SPEED_COMPATIBLE_SINCE_VERSION ||
    version > USAGE_SCAN_CACHE_VERSION
  ) {
    return cache;
  }
  if (!isRecordArray(root.models) || !isRecordArray(root.sessions)) return cache;
  if (typeof root.files !== "object" || root.files === null) return cache;

  if (!root.models.every((value) => typeof value === "string")) return cache;
  if (!root.sessions.every((value) => typeof value === "string")) return cache;
  const models = root.models as readonly string[];
  const sessions = root.sessions as readonly string[];

  const tables = { models, sessions, version };
  for (const [path, raw] of Object.entries(root.files)) {
    const file = decodeCachedFile(raw, tables, formats, isValidState);
    if (file !== null) cache.set(path, file);
  }

  return cache;
}

function makeStateValidators(
  formats: ReadonlyMap<UsageProviderKind, TranscriptUsageFormat<unknown>>,
): ReadonlyMap<UsageProviderKind, (value: unknown) => boolean> {
  return new Map(
    [...formats].map(([provider, format]) => {
      const isState = format.state === undefined ? undefined : Schema.is(format.state.schema);
      return [
        provider,
        (value: unknown) => value === null || (isState !== undefined && isState(value)),
      ] as const;
    }),
  );
}

export function pruneScanCache(cache: ScanCache, retentionCutoffMs: number): number {
  let removed = 0;
  for (const [path, entry] of cache) {
    if (entry.mtimeMs < retentionCutoffMs) {
      cache.delete(path);
      removed += 1;
    }
  }
  return removed;
}

/** Pass only newline-terminated records: an unterminated tail can still change, so the aggregator merges it per scan. */
export function dedupeWithinFile(records: readonly UsageRecord[]): readonly UsageRecord[] {
  const kept: UsageRecord[] = [];
  const firstIndex = new Map<string, number>();
  for (const record of records) {
    if (record.dedupeKey !== null) {
      const index = firstIndex.get(record.dedupeKey);
      if (index !== undefined) {
        kept[index] = mergeUsageCopies(kept[index]!, record);
        continue;
      }
      firstIndex.set(record.dedupeKey, kept.length);
    }
    kept.push(record);
  }
  return kept;
}

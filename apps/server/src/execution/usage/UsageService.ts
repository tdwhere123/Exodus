import { resolveModelAliases } from "@exodus/shared/usageMerge";
import {
  USAGE_CONTRACT_VERSION,
  UsageReadError,
  type UsageSource,
  type UsagePricing,
  type UsageSummary,
  type UsageSummaryInput,
} from "@exodus/contracts/execution";
import type { ServerSettings as ServerSettingsValue } from "@exodus/contracts/host";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { HttpClient, HttpClientResponse } from "effect/http";

import { formatMalformedUsageWarning } from "@exodus/shared/usageFormat";
import * as ServerConfig from "../../platform/config/ServerConfig.ts";
import * as ServerSettings from "../../host/settings/serverSettings.ts";
import { canonicalModelFilter, usageTimestampFilter, UsageAggregator } from "./usageAggregation.ts";
import {
  createOverrideRateTable,
  isUnlistedModel,
  parseRateTable,
  type RateTable,
} from "./usagePricing.ts";
import { makeTranscriptScan, type ScannedDir } from "./usageTranscriptScan.ts";

const LITELLM_RATES_URL =
  "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";
const LITELLM_RATES_API_URL =
  "https://api.github.com/repos/BerriAI/litellm/contents/model_prices_and_context_window.json?ref=main";

const RATES_TTL_MS = 24 * 60 * 60 * 1000;

const RATES_REFRESH_FLOOR_MS = 60 * 1000;

// mtime slack includes writes just before local midnight on the window's first day.
const MTIME_SLACK_MS = 36 * 60 * 60 * 1000;
const MAX_HOURLY_WINDOW_MS = 24 * 60 * 60 * 1000;

const RatesCacheFile = Schema.Struct({
  fetchedAtMs: Schema.Number,
  document: Schema.Unknown,
});
const decodeRatesCache = Schema.decodeUnknownEffect(Schema.fromJsonString(RatesCacheFile));
const encodeRatesCache = Schema.encodeEffect(Schema.fromJsonString(RatesCacheFile));

export class UsageService extends Context.Service<
  UsageService,
  {
    readonly readSummary: (input: UsageSummaryInput) => Effect.Effect<UsageSummary, UsageReadError>;
    readonly refreshRates: Effect.Effect<UsagePricing>;
  }
>()("@exodus/server/execution/usage/UsageService") {}

type TranscriptScan = Effect.Success<typeof makeTranscriptScan>;

const readHostId = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const hostEnvironment = yield* HostProcess.Environment;
  const hostname = yield* HostProcess.Hostname;
  const hostIdPath = path.join(config.baseDir, "usage-host-id");
  const explicitHostId = hostEnvironment["EXODUS_HOST_ID"]?.trim();
  const hostId =
    explicitHostId ||
    (yield* fileSystem.readFileString(hostIdPath).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () =>
          Effect.scoped(
            Effect.gen(function* () {
              yield* fileSystem.makeDirectory(config.baseDir, { recursive: true });
              const tempDirectory = yield* fileSystem.makeTempDirectoryScoped({
                directory: config.baseDir,
                prefix: "usage-host-id.",
              });
              const tempFile = path.join(tempDirectory, "identity");
              yield* fileSystem.writeFileString(tempFile, `${hostname}\n`);
              // Publish complete contents without replacing another initializer's identity.
              yield* fileSystem.link(tempFile, hostIdPath).pipe(
                Effect.catchIf(
                  (error) => error.reason._tag === "AlreadyExists",
                  () => Effect.void,
                ),
              );
              return yield* fileSystem.readFileString(hostIdPath);
            }),
          ),
      ),
      Effect.map((value) => value.trim() || hostname),
      Effect.orElseSucceed(() => hostname),
    ));
  return hostId;
});

// Layer helper scoped once during UsageService initialization.
const makeRates = Effect.fnUntraced(function* (writeCacheFile: TranscriptScan["writeCacheFile"]) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const httpClient = yield* HttpClient.HttpClient;
  const ratesCachePath = path.join(config.stateDir, "usage-model-rates.json");
  let rates: RateTable = new Map();
  let ratesFetchedAtMs: number | null = null;
  let ratesLastFailedAtMs: number | null = null;
  let ratesStatus: UsagePricing["status"] = "unavailable";
  const ratesLock = yield* Semaphore.make(1);

  const pricing = (): UsagePricing => ({
    status: ratesStatus,
    source: LITELLM_RATES_URL,
    fetchedAt:
      ratesFetchedAtMs === null ? null : DateTime.formatIso(DateTime.makeUnsafe(ratesFetchedAtMs)),
    knownModels: rates.size,
  });

  const fetchRates = (url: string, accept = "application/json") =>
    httpClient.get(url, { headers: { accept } }).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.json),
      Effect.map((document) => {
        const parsed = parseRateTable(document);
        return parsed.size > 0 ? { document, parsed } : null;
      }),
      Effect.timeout(10_000),
      Effect.catchCause(() => Effect.succeed(null)),
    );

  // Outside ratesLock, which a slow fetch holds: a provisional answer prices with these.
  const loadSavedRates = yield* Effect.cached(
    fileSystem.readFileString(ratesCachePath).pipe(
      Effect.flatMap((raw) => decodeRatesCache(raw)),
      Effect.map((saved) => {
        const parsed = parseRateTable(saved.document);
        if (parsed.size === 0) return;
        rates = parsed;
        ratesFetchedAtMs = saved.fetchedAtMs;
        ratesStatus = "cached";
      }),
      Effect.ignoreCause,
    ),
  );

  const loadRates = Effect.fn("UsageService.loadRates")(function* (force: boolean) {
    const now = yield* Clock.currentTimeMillis;
    const maxAgeMs = force ? RATES_REFRESH_FLOOR_MS : RATES_TTL_MS;
    yield* loadSavedRates;
    if (ratesFetchedAtMs !== null && now - ratesFetchedAtMs < maxAgeMs) return;
    if (ratesLastFailedAtMs !== null && now - ratesLastFailedAtMs < RATES_REFRESH_FLOOR_MS) return;

    let fetched = yield* fetchRates(LITELLM_RATES_URL);
    if (fetched === null) {
      fetched = yield* fetchRates(LITELLM_RATES_API_URL, "application/vnd.github.raw+json");
    }
    if (fetched === null) {
      ratesLastFailedAtMs = yield* Clock.currentTimeMillis;
      if (rates.size > 0) ratesStatus = "cached";
      return;
    }

    rates = fetched.parsed;
    ratesFetchedAtMs = now;
    ratesLastFailedAtMs = null;
    ratesStatus = "fresh";

    yield* encodeRatesCache({ fetchedAtMs: now, document: fetched.document }).pipe(
      Effect.flatMap((contents) => writeCacheFile(ratesCachePath, contents)),
      Effect.ignoreCause,
    );
  });

  const ensureRates = (force: boolean) => ratesLock.withPermit(loadRates(force));

  // Rates are kept for RATES_TTL_MS, so a model released after the table was fetched would stay unpriced
  // that long. A scan that meets a model the table does not list refetches early: once per model against
  // a fresh table, with loadRates keeping RATES_REFRESH_FLOOR_MS between attempts.
  const checkedUnlistedModels = new Set<string>();
  const refreshForUnlistedModels = Effect.fn("UsageService.refreshForUnlistedModels")(function* (
    models: ReadonlySet<string>,
  ) {
    const unlisted = [...models].filter(
      (model) => !checkedUnlistedModels.has(model) && isUnlistedModel(rates, model),
    );
    if (unlisted.length === 0) return;
    yield* ensureRates(true);
    const now = yield* Clock.currentTimeMillis;
    // A failed fetch leaves the models unchecked, so a later scan tries again.
    if (ratesFetchedAtMs === null || now - ratesFetchedAtMs >= RATES_REFRESH_FLOOR_MS) return;
    for (const model of unlisted) checkedUnlistedModels.add(model);
  });

  const refreshRates = ensureRates(true).pipe(
    Effect.map(pricing),
    Effect.withSpan("UsageService.refreshRates"),
  );

  return {
    pricing,
    refreshRates,
    ensureRates,
    refreshForUnlistedModels,
    loadSavedRates,
    currentRates: () => rates,
  };
});

function aggregateSources(
  aggregator: UsageAggregator,
  scannedDirs: readonly ScannedDir[],
  filesByDir: ReturnType<TranscriptScan["windowFiles"]>,
  hostId: string,
  fromMemory: boolean,
  transcriptFormats: TranscriptScan["transcriptFormats"],
) {
  const pending: Array<{
    readonly source: UsageSource;
    readonly dir: string;
    readonly files: ScannedDir["files"];
    readonly status: ScannedDir["status"];
    readonly scannedFiles: number;
    readonly malformedRecords: number;
    readonly warnings: ReadonlyArray<string | null>;
  }> = [];
  for (const [
    index,
    {
      provider,
      dir,
      volumeId,
      physicalSourceId,
      files,
      status,
      message,
      refreshing,
      hostId: sourceHostId,
    },
  ] of scannedDirs.entries()) {
    let scannedFiles = 0;
    let skippedFiles = 0;
    let malformedRecords = 0;
    // Distinct per directory. Buckets carry per-cell session counts, but a
    // session spans days and models, so clients total this figure instead.
    const sessionIds = new Set<string>();
    let counted = false;

    for (const file of filesByDir[index] ?? []) {
      malformedRecords += file.malformedRecords.length;
      if (file.records.length === 0) {
        skippedFiles += 1;
        continue;
      }
      scannedFiles += 1;
      for (const record of file.records) {
        if (aggregator.add(record, dir)) {
          counted = true;
          if (record.sessionId.length > 0) sessionIds.add(record.sessionId);
        }
      }
    }

    const warnings = [
      message ?? (files === null ? "No transcript directory on this environment." : null),
      malformedRecords > 0 ? formatMalformedUsageWarning(malformedRecords) : null,
    ];
    pending.push({
      dir,
      files,
      status,
      scannedFiles,
      malformedRecords,
      warnings,
      source: {
        fingerprint: {
          hostId: sourceHostId ?? hostId,
          provider,
          resolvedHomePath: dir,
          volumeId,
          ...(physicalSourceId === undefined ? {} : { physicalSourceId }),
        },
        // Replaced below, once finish() has merged every copy.
        status: "ok",
        scannedFiles,
        skippedFiles,
        malformedRecords,
        distinctSessions: sessionIds.size,
        message: warnings.length > 0 ? warnings.join(" ") : null,
        // A saved answer misses what changed since its scan, so the client must ask again. An
        // empty source stays unmarked: it would only flash a loading row.
        ...(refreshing || (fromMemory && counted && transcriptFormats.has(provider))
          ? { refreshing: true }
          : {}),
      },
    });
  }
  // Keyed records are counted once every copy is merged, so judge accounting quality after finish().
  const aggregated = aggregator.finish();
  const sources = pending.map((entry) => {
    // Accounting quality comes from the records this query finally counts for the source, after
    // model filtering, window placement and duplicate merging.
    const incompleteRecords = aggregator.incompleteRecordsOf(
      entry.source.fingerprint.provider,
      entry.dir,
    );
    const warnings = [
      ...entry.warnings,
      incompleteRecords > 0
        ? "Some transcript records omit token counts. Totals include the reported counts."
        : null,
    ].filter(Boolean);
    return {
      ...entry.source,
      status:
        entry.files === null && entry.scannedFiles === 0
          ? "missing"
          : (entry.malformedRecords > 0 || incompleteRecords > 0) && (entry.status ?? "ok") === "ok"
            ? "partial"
            : (entry.status ?? "ok"),
      message: warnings.length > 0 ? warnings.join(" ") : null,
    } satisfies UsageSource;
  });
  return { sources, aggregated };
}

const validateWindow = Effect.fn("UsageService.validateWindow")(function* (
  input: UsageSummaryInput,
) {
  if (input.sinceDay > input.untilDay) {
    return yield* new UsageReadError({
      reason: "invalidWindow",
      detail: `sinceDay '${input.sinceDay}' is after untilDay '${input.untilDay}'`,
    });
  }

  let hourlyWindow: { readonly sinceTimeMs: number; readonly untilTimeMs: number } | null = null;
  if (input.resolution === "hour") {
    const sinceTime =
      input.sinceTime === undefined ? Option.none() : DateTime.make(input.sinceTime);
    const untilTime =
      input.untilTime === undefined ? Option.none() : DateTime.make(input.untilTime);
    if (Option.isNone(sinceTime) || Option.isNone(untilTime)) {
      return yield* new UsageReadError({
        reason: "invalidWindow",
        detail: "Hourly usage requires valid sinceTime and untilTime instants",
      });
    }
    const sinceTimeMs = DateTime.toEpochMillis(sinceTime.value);
    const untilTimeMs = DateTime.toEpochMillis(untilTime.value);
    const durationMs = untilTimeMs - sinceTimeMs;
    if (durationMs <= 0 || durationMs > MAX_HOURLY_WINDOW_MS) {
      return yield* new UsageReadError({
        reason: "invalidWindow",
        detail: "Hourly usage window must be greater than zero and at most 24 hours",
      });
    }
    hourlyWindow = { sinceTimeMs, untilTimeMs };
  }

  return hourlyWindow;
});

function modelsToPrice(
  filesByDir: ReturnType<TranscriptScan["windowFiles"]>,
  modelAliases: ReturnType<typeof resolveModelAliases>,
  priceOverrides: ReturnType<typeof createOverrideRateTable>,
) {
  // The models priced below, as UsageAggregator resolves them: an alias replaces rateModel.
  const rateModels = new Set<string>();
  for (const files of filesByDir) {
    for (const file of files) {
      for (const record of file.records) {
        const alias = modelAliases.get(record.model);
        const model = alias ?? record.model;
        if (priceOverrides.has(model.trim())) continue;
        rateModels.add(alias === undefined ? (record.rateModel ?? model) : model);
      }
    }
  }
  return rateModels;
}

function makeSummaryScanner(
  scan: TranscriptScan,
  rateService: Effect.Success<ReturnType<typeof makeRates>>,
  hostId: string,
) {
  const {
    ensureScanCacheLoaded,
    resolveScan,
    collectDirs,
    windowFiles,
    prune,
    transcriptFormats,
    providerRateModels,
  } = scan;
  const { pricing, ensureRates, loadSavedRates, refreshForUnlistedModels, currentRates } =
    rateService;
  const scanSummary = Effect.fn("UsageService.scanSummary")(function* (
    input: UsageSummaryInput,
    settings: ServerSettingsValue,
    provisional: boolean,
  ) {
    const hourlyWindow = yield* validateWindow(input);
    const startedAtMs = yield* Clock.currentTimeMillis;
    yield* ensureScanCacheLoaded;

    const windowStart = DateTime.make(`${input.sinceDay}T00:00:00Z`);
    if (Option.isNone(windowStart)) {
      return yield* new UsageReadError({
        reason: "invalidWindow",
        detail: `sinceDay '${input.sinceDay}' is not a valid date`,
      });
    }
    const windowStartMs =
      (hourlyWindow?.sinceTimeMs ?? DateTime.toEpochMillis(windowStart.value)) - MTIME_SLACK_MS;

    const retentionCutoffMs =
      settings.usageHistoryRetentionDays === "unlimited"
        ? 0
        : Math.max(0, startedAtMs - settings.usageHistoryRetentionDays * 24 * 60 * 60 * 1000);

    const inWindow = usageTimestampFilter({ ...input, ...hourlyWindow });

    const awaitRefresh = input.awaitRefresh === true;
    const collect = Effect.gen(function* () {
      const { resolved, fromMemory } = yield* resolveScan(
        settings,
        retentionCutoffMs,
        awaitRefresh,
        provisional,
        windowStartMs,
      );
      const [, scanned] = yield* Effect.all(
        [
          fromMemory ? loadSavedRates : provisional ? ensureRates(false) : Effect.void,
          collectDirs(resolved, windowStartMs, fromMemory),
        ],
        { concurrency: 2 },
      );
      return { scannedDirs: scanned, fromMemory };
    });
    const [{ scannedDirs, fromMemory }] = yield* Effect.all(
      [collect, provisional ? Effect.void : ensureRates(false)],
      { concurrency: 2 },
    );

    const priceOverrides = createOverrideRateTable(settings.usagePriceOverrides);
    const modelAliases = resolveModelAliases(settings.usageModelAliases);
    // Deleted transcripts' saved usage still aggregates and deduplicates normally.
    const retainedSinceMs = Math.max(windowStartMs, retentionCutoffMs);
    const filesByDir = windowFiles(scannedDirs, fromMemory, retainedSinceMs, inWindow);
    const rateModels = modelsToPrice(filesByDir, modelAliases, priceOverrides);
    // A saved answer prices with saved rates and the full scan after it refetches.
    if (!fromMemory) yield* refreshForUnlistedModels(rateModels);

    const summaryPricing = pricing();

    const aggregator = new UsageAggregator({
      timeZone: input.timeZone,
      sinceDay: input.sinceDay,
      untilDay: input.untilDay,
      resolution: input.resolution ?? "day",
      ...hourlyWindow,
      rates: currentRates(),
      priceOverrides,
      modelAliases,
      rateModel: (provider, model) => providerRateModels.get(provider)?.(model),
      ...(input.modelFilter === undefined ? {} : { modelFilter: input.modelFilter }),
    });

    const { sources, aggregated } = aggregateSources(
      aggregator,
      scannedDirs,
      filesByDir,
      hostId,
      fromMemory,
      transcriptFormats,
    );
    yield* prune(settings, retentionCutoffMs);
    const readAt = yield* DateTime.now;
    const finishedAtMs = yield* Clock.currentTimeMillis;

    const summary = {
      contractVersion: USAGE_CONTRACT_VERSION,
      readAt: DateTime.formatIso(readAt),
      timeZone: input.timeZone,
      sinceDay: input.sinceDay,
      untilDay: input.untilDay,
      buckets: aggregated.buckets,
      sources,
      pricing: summaryPricing,
      scanDurationMs: Math.max(0, finishedAtMs - startedAtMs),
      ...(input.modelFilter === undefined ? {} : { modelFilter: input.modelFilter }),
    } satisfies UsageSummary;
    return { summary, fromMemory };
  });
  return scanSummary;
}

const make = Effect.gen(function* () {
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const hostId = yield* readHostId;
  const scan = yield* makeTranscriptScan;
  const rateService = yield* makeRates(scan.writeCacheFile);
  const { refreshRates } = rateService;
  const { schedulePersist, awaitPersisted } = scan;
  const scanSummary = makeSummaryScanner(scan, rateService, hostId);
  const readSettings = settingsService.getSettings.pipe(
    Effect.catchCause(
      (cause) =>
        new UsageReadError({
          reason: "scanFailed",
          detail: "Server settings could not be read.",
          cause: Cause.squash(cause),
        }),
    ),
  );

  const readWindow = Effect.fn("UsageService.readWindow")(function* (
    input: UsageSummaryInput,
    settings: ServerSettingsValue,
    provisional: boolean,
  ) {
    const { summary, fromMemory } = yield* scanSummary(input, settings, provisional);
    // With nothing marked refreshing the client would keep a saved answer as final.
    return fromMemory && !summary.sources.some((source) => source.refreshing === true)
      ? (yield* scanSummary(input, settings, false)).summary
      : summary;
  });

  const inflightScans = new Map<string, Deferred.Deferred<UsageSummary, UsageReadError>>();

  const scanKey = (
    input: UsageSummaryInput,
    settings: ServerSettingsValue,
    provisional: boolean,
  ): string =>
    JSON.stringify([
      input.timeZone,
      input.sinceDay,
      input.untilDay,
      input.resolution ?? "day",
      input.sinceTime ?? null,
      input.untilTime ?? null,
      settings,
      input.awaitRefresh === true,
      provisional,
      input.modelFilter ?? null,
    ]);

  const readSummary = Effect.fn("UsageService.readSummary")(function* (
    requested: UsageSummaryInput,
  ) {
    const { modelFilter: requestedFilter, ...unfiltered } = requested;
    const modelFilter = canonicalModelFilter(requestedFilter);
    const input = modelFilter === undefined ? unfiltered : { ...unfiltered, modelFilter };
    const settings = yield* readSettings;
    const provisional = input.provisional === true && input.awaitRefresh !== true;
    const key = scanKey(input, settings, provisional);
    const deferred = yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const existing = inflightScans.get(key);
        if (existing !== undefined) return existing;

        // Register and fork atomically so cancellation cannot leave a Deferred without a scan.
        const created = Deferred.makeUnsafe<UsageSummary, UsageReadError>();
        inflightScans.set(key, created);
        // Detach so caller departure cannot cancel shared scans; finished scans warm the cache.
        // Register writes before releasing waiters, but start writing after delivering their summary.
        yield* readWindow(input, settings, provisional).pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => inflightScans.delete(key)).pipe(
              Effect.andThen(Exit.isSuccess(exit) ? schedulePersist : Effect.void),
              Effect.andThen(Deferred.done(created, exit)),
            ),
          ),
          Effect.forkDetach,
        );
        return created;
      }),
    );
    return yield* Deferred.await(deferred);
  });

  return { readSummary, refreshRates, awaitPersisted } as const;
});

export const layer = Layer.effect(UsageService, make);

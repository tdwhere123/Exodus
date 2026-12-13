import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { PI_DRIVER_KIND, type TurnTokenUsage } from "@exodus/contracts/execution";
import type { ProviderInstanceEnvironment } from "@exodus/contracts/protocol/identity";

import { mergeProviderInstanceEnvironment } from "@exodus/provider-core/server/instanceEnvironment";
import { expandHomePath } from "@exodus/provider-core/server/pathExpansion";
import {
  parseTimestampMs,
  tokenCount,
  totalTokens,
  type ProviderUsageReader,
  type TranscriptUsageFormat,
  type UsageRecord,
} from "@exodus/provider-core/server/usage";
import * as HostProcess from "@exodus/shared/HostProcess";
import type { PiSettings } from "../../settings.ts";
import {
  piRecordField as recordField,
  piRecordNumber as recordNumber,
  piRecordString as recordString,
} from "../protocol/rpc.ts";
import { PI_ARGUMENTS_WITH_VALUES, resolvePiLaunchArgs } from "../protocol/mcpInjection.ts";

const PiScanState = Schema.Struct({ sessionId: Schema.mutableKey(Schema.String) });
const Usage = Schema.Struct({
  input: Schema.optional(Schema.Unknown),
  output: Schema.optional(Schema.Unknown),
  cacheRead: Schema.optional(Schema.Unknown),
  cacheWrite: Schema.optional(Schema.Unknown),
  reasoning: Schema.optional(Schema.Unknown),
  cost: Schema.optional(Schema.Struct({ total: Schema.Unknown })),
});
const Identity = { id: Schema.NonEmptyString, timestamp: Schema.String };
const Model = { provider: Schema.NonEmptyString, model: Schema.NonEmptyString };
const Entry = Schema.Union([
  Schema.Struct({ type: Schema.Literal("session"), id: Schema.NonEmptyString }),
  Schema.Struct({
    ...Identity,
    type: Schema.Literal("message"),
    message: Schema.Union([
      Schema.Struct({
        ...Model,
        role: Schema.Literal("assistant"),
        responseModel: Schema.optional(Schema.NonEmptyString),
        usage: Usage,
      }),
      Schema.Struct({ role: Schema.Literal("toolResult"), usage: Usage }),
    ]),
  }),
  Schema.Struct({ ...Identity, ...Model, type: Schema.Literal("usage"), usage: Usage }),
  Schema.Struct({
    ...Identity,
    type: Schema.Literals(["compaction", "branch_summary"]),
    usage: Usage,
  }),
]);
const decodeEntry = Schema.decodeUnknownOption(Entry);

function parseRecord(parsed: unknown, state: typeof PiScanState.Type): readonly UsageRecord[] {
  const decoded = decodeEntry(parsed);
  if (Option.isNone(decoded)) return [];
  const entry = decoded.value;
  if (entry.type === "session") {
    state.sessionId = entry.id;
    return [];
  }
  const timestampMs = parseTimestampMs(entry.timestamp);
  if (timestampMs === null) return [];
  const source = entry.type === "message" ? entry.message : entry;
  const usage = source.usage;
  // Auxiliary tool/summary records lack model attribution; match Pi's breakdown.
  const rateModel =
    "model" in source
      ? "responseModel" in source
        ? (source.responseModel ?? source.model)
        : source.model
      : undefined;
  const model = "provider" in source ? `${source.provider}/${rateModel}` : "Tools/summaries";
  const isReported = (count: unknown) =>
    typeof count === "number" && Number.isFinite(count) && count >= 0;
  const outputReported = isReported(usage.output);
  const incomplete = !isReported(usage.input) || !outputReported;
  const reasoningTokens = tokenCount(usage.reasoning);
  const outputTokens = outputReported ? tokenCount(usage.output) : reasoningTokens;
  const totals = {
    // Pi's input/cache counters are already disjoint.
    uncachedInputTokens: tokenCount(usage.input),
    cachedInputTokens: tokenCount(usage.cacheRead),
    cacheCreationTokens: tokenCount(usage.cacheWrite),
    outputTokens,
    reasoningTokens: Math.min(outputTokens, reasoningTokens),
  };
  const cost = usage.cost?.total;
  // Omitted Pi rates default to zero; use shared estimates without positive transcript cost.
  const reportedCostUsd =
    typeof cost === "number" && Number.isFinite(cost) && cost > 0 ? cost : null;
  const hasPartialCounters =
    incomplete &&
    [usage.input, usage.output, usage.cacheRead, usage.cacheWrite, usage.reasoning].some(
      isReported,
    );
  if (totalTokens(totals) === 0 && reportedCostUsd === null && !hasPartialCounters) return [];
  return [
    {
      provider: "pi",
      timestampMs,
      model,
      ...(rateModel === undefined ? {} : { rateModel }),
      sessionId: state.sessionId,
      totals,
      ...(incomplete ? { incomplete: true } : {}),
      reportedCostUsd,
      speed: "standard",
      // Forks preserve IDs/timestamps; short random IDs need timestamp/model to avoid cross-session collisions.
      dedupeKey: JSON.stringify(["pi", entry.id, entry.timestamp, model]),
    },
  ];
}

export const piUsageFormat: TranscriptUsageFormat<typeof PiScanState.Type> = {
  selectFields: {
    type: true,
    id: true,
    timestamp: true,
    provider: true,
    model: true,
    usage: true,
    message: { role: true, provider: true, model: true, responseModel: true, usage: true },
  },
  usageMarkers: ['"usage"', '"session"'],
  parseLine: (line, state) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return [];
    }
    return parseRecord(parsed, state);
  },
  parseProjected: parseRecord,
  state: { initial: () => ({ sessionId: "" }), schema: PiScanState },
};

export const piUsageReader: ProviderUsageReader<PiSettings, Path.Path> = {
  kind: "transcripts",
  provider: "pi",
  format: piUsageFormat,
  // Pi model IDs are `<provider>/<rate model>`.
  rateModel: (model) => model.slice(model.indexOf("/") + 1),
  directories: Effect.fn("piUsageReader.directories")(function* ({
    config,
    environment: instanceEnvironment,
    baseDir,
  }) {
    const path = yield* Path.Path;
    const home = yield* HostProcess.HomeDirectory;
    const platform = yield* HostProcess.Platform;
    const environment = yield* resolvePiInstanceEnvironment(instanceEnvironment, baseDir, path);
    const launchHome = piHome(environment, home, platform);
    const sessionDirArg = config === undefined ? undefined : piLaunchSessionDir(config.launchArgs);
    const launchDir =
      sessionDirArg === undefined ? undefined : expandHomePath(sessionDirArg, launchHome);
    // --session-dir moves only Exodus-launched sessions; terminal sessions stay in Pi's own directory.
    return [
      ...(launchDir !== undefined && path.isAbsolute(launchDir)
        ? [{ dir: path.resolve(launchDir) }]
        : []),
      { dir: resolvePiSessionsDir(environment, launchHome, path) },
    ];
  }),
};

function piLaunchSessionDir(launchArgs: string): string | undefined {
  const resolved = resolvePiLaunchArgs(launchArgs);
  if (!resolved.ok) return undefined;
  let sessionDir: string | undefined;
  for (let index = 0; index < resolved.args.length; index += 1) {
    const arg = resolved.args[index];
    if (arg === undefined || !PI_ARGUMENTS_WITH_VALUES.has(arg)) continue;
    index += 1;
    if (arg === "--session-dir") sessionDir = resolved.args[index] || undefined;
  }
  return sessionDir;
}

/** The home Pi resolves `~` against: the instance's HOME (USERPROFILE on Windows), else the host's. */
function piHome(
  environment: NodeJS.ProcessEnv,
  hostHome: string,
  platform: NodeJS.Platform,
): string {
  return (platform === "win32" ? environment.USERPROFILE : environment.HOME) || hostHome;
}

const PI_AGENT_DIR = "PI_CODING_AGENT_DIR";
const PI_SESSION_DIR = "PI_CODING_AGENT_SESSION_DIR";

export function resolvePiAgentDirectories(
  environment: NodeJS.ProcessEnv,
  baseDir: string,
  path: Pick<Path.Path, "join">,
): { readonly agentDir: string; readonly sessionDir: string } {
  const agentDir = environment[PI_AGENT_DIR]?.trim() || path.join(baseDir, "pi", "agent");
  return {
    agentDir,
    sessionDir: environment[PI_SESSION_DIR]?.trim() || path.join(agentDir, "sessions"),
  };
}

/** Storage follows the Exodus instance even when the host runs inside another Pi session. */
export const resolvePiInstanceEnvironment = Effect.fn("resolvePiInstanceEnvironment")(function* (
  instanceEnvironment: ProviderInstanceEnvironment | undefined,
  baseDir: string,
  path: Path.Path,
) {
  const hostEnvironment = yield* HostProcess.Environment;
  const baseEnvironment = Object.fromEntries(
    Object.entries(hostEnvironment).filter(([key]) => {
      const name = key.toUpperCase();
      return name !== PI_AGENT_DIR && name !== PI_SESSION_DIR && name !== "ELECTRON_RUN_AS_NODE";
    }),
  );
  const environment = yield* mergeProviderInstanceEnvironment(instanceEnvironment, baseEnvironment);
  const { agentDir, sessionDir } = resolvePiAgentDirectories(environment, baseDir, path);
  return {
    ...environment,
    [PI_AGENT_DIR]: agentDir,
    [PI_SESSION_DIR]: sessionDir,
  };
});

export const resolveInstanceTerminalEnvironment = Effect.fn("resolveInstanceTerminalEnvironment")(
  function* (
    driver: string,
    instanceEnvironment: ProviderInstanceEnvironment | undefined,
    baseDir: string,
    path: Path.Path,
    overlay?: Record<string, string>,
  ) {
    if (driver !== PI_DRIVER_KIND) {
      return yield* mergeProviderInstanceEnvironment(instanceEnvironment, overlay ?? {});
    }

    const instance = yield* mergeProviderInstanceEnvironment(instanceEnvironment, {});
    const windows = (yield* HostProcess.Platform) === "win32";
    const environment = { ...instance };
    for (const [name, value] of Object.entries(overlay ?? {})) {
      environment[windows ? name.toUpperCase() : name] = value;
    }
    const { agentDir, sessionDir } = resolvePiAgentDirectories(environment, baseDir, path);
    return { ...environment, [PI_AGENT_DIR]: agentDir, [PI_SESSION_DIR]: sessionDir };
  },
);

/** Where Pi stores session JSONL files for a provider environment, matching Pi's own lookup. */
function resolvePiSessionsDir(
  environment: NodeJS.ProcessEnv,
  home: string,
  path: Path.Path,
): string {
  const sessionDir = environment.PI_CODING_AGENT_SESSION_DIR?.trim();
  if (sessionDir) return path.resolve(expandHomePath(sessionDir, home));
  const agentDir = environment.PI_CODING_AGENT_DIR?.trim();
  return path.resolve(
    agentDir ? expandHomePath(agentDir, home) : path.join(home, ".exodus", "pi", "agent"),
    "sessions",
  );
}

export function nonNegativeInteger(input: unknown, key: string): number | undefined {
  const value = recordNumber(input, key);
  return value === undefined ? undefined : Math.max(0, Math.trunc(value));
}

export function settledPiMessageUsage(
  message: unknown,
  _contextWindow?: number | null,
): TurnTokenUsage | undefined {
  const stop = recordString(message, "stopReason");
  // Pi constructs zero-filled usage for synthetic provider failures.
  if (stop === "error" || stop === "aborted") return undefined;
  const usage = recordField(message, "usage");
  const count = (key: string) => {
    const value = recordNumber(usage, key);
    return value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  };
  const input = count("input");
  const outputTokens = count("output");
  const cachedInputTokens = count("cacheRead");
  const cacheCreationTokens = count("cacheWrite");
  const reasoningTokens = count("reasoning");
  if (
    input === 0 &&
    outputTokens === 0 &&
    cachedInputTokens === 0 &&
    cacheCreationTokens === 0 &&
    count("totalTokens") === 0 &&
    reasoningTokens === undefined
  ) {
    return undefined;
  }
  const inputTokens =
    input === undefined ? undefined : input + (cachedInputTokens ?? 0) + (cacheCreationTokens ?? 0);
  return piTurnCounters({
    inputTokens,
    outputTokens,
    cachedInputTokens,
    cacheCreationTokens,
    reasoningTokens,
  });
}

function piTurnCounters({
  inputTokens,
  outputTokens,
  cachedInputTokens,
  cacheCreationTokens,
  reasoningTokens,
  partial,
}: {
  inputTokens: number | undefined;
  outputTokens: number | undefined;
  cachedInputTokens: number | undefined;
  cacheCreationTokens: number | undefined;
  reasoningTokens: number | undefined;
  partial?: boolean;
}): TurnTokenUsage | undefined {
  if (inputTokens === undefined && outputTokens === undefined && reasoningTokens === undefined) {
    return undefined;
  }
  const optionalFields = {
    ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }),
    ...(cacheCreationTokens === undefined ? {} : { cacheCreationTokens }),
    ...(reasoningTokens === undefined ? {} : { reasoningTokens }),
    hasSubagents: false,
  } as const;
  if (!partial && inputTokens !== undefined && outputTokens !== undefined) {
    return {
      usageScope: "main_agent",
      usageStatus: "complete",
      inputTokens,
      outputTokens,
      ...optionalFields,
    };
  }
  return {
    usageScope: "main_agent",
    usageStatus: "partial",
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
    ...optionalFields,
  };
}

// A steer held during manual compaction can resume on the same provider turn.
// undefined = no such phase, null = phase ran but did not report its counters.
export function settledPiTurnUsage(
  summary: TurnTokenUsage | null | undefined,
  answer: TurnTokenUsage | null | undefined,
): TurnTokenUsage | undefined {
  if (summary === undefined) return answer ?? undefined;
  if (answer === undefined) return summary ?? undefined;
  if (!summary || !answer) {
    const known = summary ?? answer;
    return known ? { ...known, usageStatus: "partial" } : undefined;
  }
  const add = (a?: number, b?: number) => (a === undefined ? b : b === undefined ? a : a + b);
  return piTurnCounters({
    inputTokens: add(summary.inputTokens, answer.inputTokens),
    outputTokens: add(summary.outputTokens, answer.outputTokens),
    cachedInputTokens: add(summary.cachedInputTokens, answer.cachedInputTokens),
    cacheCreationTokens: add(summary.cacheCreationTokens, answer.cacheCreationTokens),
    reasoningTokens: add(summary.reasoningTokens, answer.reasoningTokens),
    partial: summary.usageStatus !== "complete" || answer.usageStatus !== "complete",
  });
}

import { RELEASE_HOME_NAME } from "@exodus/shared/devHome";
import {
  WorkspaceFileSubscriptionConfig,
  type ObservationInstant,
} from "@exodus/contracts/observation";
import { EntityVersion, ProjectId, Revision } from "@exodus/contracts/protocol/identity";
import type {
  NormalizedObservationFactInput,
  ObservationBaselineSnapshot,
  ObservationFactBatch,
} from "@exodus/observation-core/collector";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS,
  defineEnvironmentSource,
  type ObservationCursor,
  type ObservationHistoryGap,
} from "@exodus/observation-core/source";
import * as Schema from "effect/Schema";

import { parseIgnoreFile, type IgnoreFile } from "../fs/IgnorePatterns.ts";

const WORKSPACE_FILE_DEBOUNCE_MS = 400;
export const WORKSPACE_FILE_DIRECTORY_BUDGET = 2_048;
export const WORKSPACE_FILE_SCAN_BUDGET = 8_000;
export const WORKSPACE_FILE_DIGEST_MAX_BYTES = 64 * 1024;
export const WORKSPACE_FILE_FACT_LIMIT = 64;

export { WorkspaceFileSubscriptionConfig } from "@exodus/contracts/observation";

export interface CanonicalWorkspaceFileConfig {
  readonly projectId?: ProjectId;
  readonly directory?: string;
  readonly includeGlobs: ReadonlyArray<string>;
  readonly excludeGlobs: ReadonlyArray<string>;
  readonly respectGitignore: boolean;
  readonly debounceMs: number;
}

const uniqueSorted = (values: ReadonlyArray<string> | undefined) =>
  [...new Set(values ?? [])].toSorted((left, right) => left.localeCompare(right));

export const canonicalWorkspaceFileConfig = (
  config: WorkspaceFileSubscriptionConfig,
): CanonicalWorkspaceFileConfig => ({
  ...(config.projectId === undefined ? {} : { projectId: config.projectId }),
  ...(config.directory === undefined ? {} : { directory: config.directory }),
  includeGlobs: uniqueSorted(config.includeGlobs),
  excludeGlobs: uniqueSorted(config.excludeGlobs),
  respectGitignore: config.respectGitignore ?? true,
  debounceMs: config.debounceMs ?? WORKSPACE_FILE_DEBOUNCE_MS,
});

export const workspaceFileTargetKey = (config: WorkspaceFileSubscriptionConfig) =>
  JSON.stringify(canonicalWorkspaceFileConfig(config));

export const workspaceFileFilterDigest = (config: WorkspaceFileSubscriptionConfig) => {
  const canonical = canonicalWorkspaceFileConfig(config);
  return JSON.stringify({
    includeGlobs: canonical.includeGlobs,
    excludeGlobs: canonical.excludeGlobs,
    respectGitignore: canonical.respectGitignore,
    debounceMs: canonical.debounceMs,
  });
};

export const workspaceFileSourceDefinition = defineEnvironmentSource({
  kind: BUILTIN_OBSERVATION_SOURCE_KINDS.workspaceFiles,
  trustTier: "host_local",
  configVersion: 1,
  configSchema: WorkspaceFileSubscriptionConfig,
  supportedCoverageModes: ["push_stream", "latest_snapshot"],
  normalizeTarget: (config) => {
    const canonical = canonicalWorkspaceFileConfig(config);
    const target = canonical.projectId ?? canonical.directory ?? "workspace";
    return target.length <= 512 ? target : target.slice(0, 512);
  },
  normalizeFilter: workspaceFileFilterDigest,
  describeSource: (config) => {
    const canonical = canonicalWorkspaceFileConfig(config);
    return canonical.projectId ?? canonical.directory ?? "workspace files";
  },
});

const decodeConfigJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(WorkspaceFileSubscriptionConfig),
);

export const workspaceFileCollectionConfig = (targetKey: string, filterDigest: string) => {
  const decoded = decodeConfigJson(targetKey);
  if (decoded._tag === "None") return undefined;
  const canonical = canonicalWorkspaceFileConfig(decoded.value);
  if (workspaceFileTargetKey(canonical) !== targetKey) return undefined;
  if (workspaceFileFilterDigest(canonical) !== filterDigest) return undefined;
  return canonical;
};

export type WorkspaceFileChangeKind = "created" | "modified" | "deleted" | "renamed";
export type WorkspaceFileOrigin = "exodus_write" | "external";
export type WorkspaceFileEntryKind = "file" | "directory" | "symlink";

export const WorkspaceFileEntityState = Schema.Struct({
  relativePath: Schema.String,
  byteSize: Schema.Number,
  mtimeNs: Schema.String,
  digest: Schema.optionalKey(Schema.String),
  origin: Schema.Literals(["exodus_write", "external"]),
  present: Schema.Boolean,
  entryKind: Schema.Literals(["file", "directory", "symlink"]),
});

export type WorkspaceFileEntityState = typeof WorkspaceFileEntityState.Type;

const decodeEntityState = Schema.decodeUnknownOption(WorkspaceFileEntityState);

export const readWorkspaceFileEntityState = (
  state: unknown,
): WorkspaceFileEntityState | undefined => {
  const decoded = decodeEntityState(state);
  return decoded._tag === "Some" ? decoded.value : undefined;
};

export interface IgnoreRule {
  readonly directory: string;
  readonly file: IgnoreFile;
}

export const compileGlob = (pattern: string): IgnoreFile => parseIgnoreFile(pattern);

const globMatches = (pattern: IgnoreFile, relativePath: string) =>
  pattern.decide(relativePath, false) === "ignored";

const DENIED_HOME_NAMES = [
  ".ssh",
  ".t3",
  ".pi",
  ".codex",
  ".claude",
  ".exodus",
  RELEASE_HOME_NAME,
] as const;

/** Host credential and agent homes are never a watch root, even if a project row names them. */
export const isDeniedWatchRoot = (realPath: string, home: string, separator: string) => {
  const normalizedHome = home.endsWith(separator) ? home.slice(0, -1) : home;
  return DENIED_HOME_NAMES.some((name) => {
    const denied = `${normalizedHome}${separator}${name}`;
    return realPath === denied || realPath.startsWith(`${denied}${separator}`);
  });
};

export const pathWithinRoot = (relative: string) => {
  if (relative === "" || relative.startsWith("/") || relative.split("/").includes(".."))
    return false;
  return !relative.split("/").includes(".git");
};

const ignoredByRules = (
  rules: ReadonlyArray<IgnoreRule>,
  relativePath: string,
  isDirectory: boolean,
) => {
  for (const rule of rules) {
    if (rule.directory !== "" && !relativePath.startsWith(`${rule.directory}/`)) {
      continue;
    }
    const local =
      rule.directory === "" ? relativePath : relativePath.slice(rule.directory.length + 1);
    const decision = rule.file.decide(local, isDirectory);
    if (decision === "ignored") return true;
    if (decision === "included") return false;
  }
  return false;
};

export const workspaceFileFilterDecision = (
  config: CanonicalWorkspaceFileConfig,
  rules: ReadonlyArray<IgnoreRule>,
  relativePath: string,
  isDirectory: boolean,
) => {
  if (!pathWithinRoot(relativePath)) return "not_authorized";
  if (config.respectGitignore && ignoredByRules(rules, relativePath, isDirectory)) return "ignored";
  if (config.excludeGlobs.some((pattern) => globMatches(compileGlob(pattern), relativePath)))
    return "excluded";
  // Include globs select files. Directories still have to be entered to reach those files.
  if (
    !isDirectory &&
    config.includeGlobs.length > 0 &&
    !config.includeGlobs.some((pattern) => globMatches(compileGlob(pattern), relativePath))
  )
    return "not_included";
  return "matches";
};

export const passesWorkspaceFileFilter = (
  ...input: Parameters<typeof workspaceFileFilterDecision>
) => workspaceFileFilterDecision(...input) === "matches";

export const workspaceFileSummary = (kind: WorkspaceFileChangeKind, relativePath: string) => {
  const summary = `${kind} ${relativePath}`;
  return summary.length <= 256 ? summary : `${summary.slice(0, 253)}...`;
};

export function buildWorkspaceFileBatch(input: {
  readonly subscriptionId: ObservationFactBatch["subscriptionId"];
  readonly cursor: ObservationCursor | null;
  readonly now: ObservationInstant;
  readonly facts: ReadonlyArray<NormalizedObservationFactInput>;
  readonly baseline?: ObservationBaselineSnapshot;
  readonly gap?: ObservationHistoryGap | null;
}): ObservationFactBatch {
  const { subscriptionId, cursor, now, facts, baseline, gap } = input;
  const version = (cursor?.version ?? 0) + 1;
  const coverageMode = facts.length === 0 ? "latest_snapshot" : "push_stream";
  const historyGap = gap ?? cursor?.historyGap ?? null;
  return {
    subscriptionId,
    sourceKind: workspaceFileSourceDefinition.kind,
    facts: [...facts],
    nextCursor: {
      subscriptionId,
      cursorToken: `watch:${version}`,
      coverageMode,
      coveredFromAt: facts[0]?.occurredAt ?? now,
      coveredThroughAt: facts.at(-1)?.occurredAt ?? now,
      historyGap,
      syncedAt: now,
      version: EntityVersion.make(version),
    },
    coverageInterval: {
      subscriptionId,
      cursorVersion: Revision.make(version),
      intervalOrdinal: 0,
      coverageMode,
      coveredFromAt: facts[0]?.occurredAt ?? now,
      coveredThroughAt: facts.at(-1)?.occurredAt ?? now,
      historyGap: null,
      recordedAt: now,
    },
    ...(baseline === undefined ? {} : { baselineSnapshot: baseline }),
  };
}

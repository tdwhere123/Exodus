// @effect-diagnostics-next-line nodeBuiltinImport:off -- Synchronous SHA-256 digest bounds normalized filter keys cleanly.
import * as NodeCrypto from "node:crypto";
import { PositiveInt, TrimmedNonEmptyString } from "@exodus/contracts/protocol/identity";
import { PullRequestListState } from "@exodus/contracts/workspace";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS,
  defineEnvironmentSource,
} from "@exodus/observation-core/source";
import { copySorted } from "@exodus/shared/Array";
import { canonicalRepositoryPath } from "@exodus/shared/git";
import {
  normalizeHost,
  normalizeRefName,
} from "@exodus/source-control-core/server/pullRequestUtils";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const MIN_PULL_REQUEST_POLL_INTERVAL_MS = 15_000;
export const DEFAULT_PULL_REQUEST_POLL_INTERVAL_MS = 60_000;
export const MAX_PULL_REQUEST_POLL_INTERVAL_MS = 86_400_000;
export const PULL_REQUEST_SOURCE_CONFIG_VERSION = PositiveInt.make(1);

const MAX_NORMALIZED_FILTER_LENGTH = 1024;

const strictStruct = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.Struct(fields).annotate({ parseOptions: { onExcessProperty: "error" } });

export const PullRequestHost = TrimmedNonEmptyString.check(
  Schema.isMaxLength(200),
  Schema.makeFilter(
    (value) => !/[\s/\\]/u.test(value) && !value.includes("..") && !value.includes(":"),
    { expected: "a repository host name without scheme or path" },
  ),
);
export type PullRequestHost = typeof PullRequestHost.Type;

export const PullRequestRepositorySlug = TrimmedNonEmptyString.check(
  Schema.isMaxLength(240),
  Schema.makeFilter(
    (value) => {
      const stripped = value.replace(/^\/+|\/+$/gu, "").replace(/\.git$/iu, "");
      if (stripped.length === 0 || /[\s:\\]/u.test(stripped) || stripped.includes("..")) {
        return false;
      }
      const segments = stripped.split("/");
      return segments.length >= 2 && segments.every((segment) => segment.length > 0);
    },
    { expected: "a repository slug such as owner/repository" },
  ),
);
export type PullRequestRepositorySlug = typeof PullRequestRepositorySlug.Type;

export const PullRequestPollIntervalMs = Schema.Int.check(
  Schema.isBetween({
    minimum: MIN_PULL_REQUEST_POLL_INTERVAL_MS,
    maximum: MAX_PULL_REQUEST_POLL_INTERVAL_MS,
  }),
);
export type PullRequestPollIntervalMs = typeof PullRequestPollIntervalMs.Type;

export const PullRequestWatchFilter = strictStruct({
  state: Schema.optionalKey(PullRequestListState),
  includeDrafts: Schema.optionalKey(Schema.Boolean),
  baseBranch: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  labels: Schema.optionalKey(
    Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(128))).check(
      Schema.isMaxLength(25),
    ),
  ),
  author: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  viewerLogin: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
});
export type PullRequestWatchFilter = typeof PullRequestWatchFilter.Type;

export const PullRequestSubscriptionConfig = strictStruct({
  host: PullRequestHost,
  repository: PullRequestRepositorySlug,
  number: Schema.optionalKey(PositiveInt),
  watchFilter: Schema.optionalKey(PullRequestWatchFilter),
  pollIntervalMs: Schema.optionalKey(PullRequestPollIntervalMs),
});
export type PullRequestSubscriptionConfig = typeof PullRequestSubscriptionConfig.Type;

export function normalizePullRequestHost(host: string): string {
  return normalizeHost(host);
}

export function normalizePullRequestRepository(repository: string): string {
  const stripped = repository
    .trim()
    .replace(/^\/+|\/+$/gu, "")
    .replace(/\.git$/iu, "");
  return canonicalRepositoryPath(stripped) || stripped.toLowerCase();
}

export function normalizePullRequestTarget(
  config: Pick<PullRequestSubscriptionConfig, "host" | "repository" | "number">,
): string {
  const host = normalizePullRequestHost(config.host);
  const repository = normalizePullRequestRepository(config.repository);
  return config.number !== undefined
    ? `pr:${host}/${repository}#${config.number}`
    : `repo:${host}/${repository}`;
}

function normalizeOptionalLogin(value: string | undefined): string | null {
  if (value === undefined) return null;
  const trimmed = value.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeFilterLabels(labels: ReadonlyArray<string> | undefined): ReadonlyArray<string> {
  if (labels === undefined || labels.length === 0) return [];
  const unique = new Set<string>();
  for (const label of labels) {
    const trimmed = label.trim().toLowerCase();
    if (trimmed.length > 0) unique.add(trimmed);
  }
  return copySorted([...unique], (left, right) => left.localeCompare(right));
}

function canonicalPullRequestFilter(filter: PullRequestWatchFilter | undefined) {
  const baseBranch = filter?.baseBranch ? normalizeRefName(filter.baseBranch) : null;
  return {
    author: normalizeOptionalLogin(filter?.author),
    baseBranch: baseBranch && baseBranch.length > 0 ? baseBranch : null,
    includeDrafts: filter?.includeDrafts ?? true,
    labels: normalizeFilterLabels(filter?.labels),
    state: filter?.state ?? "open",
    viewerLogin: normalizeOptionalLogin(filter?.viewerLogin),
  };
}

export function normalizePullRequestFilter(
  config: Pick<PullRequestSubscriptionConfig, "watchFilter">,
): string {
  const serialized = JSON.stringify(canonicalPullRequestFilter(config.watchFilter));
  if (serialized.length <= MAX_NORMALIZED_FILTER_LENGTH) {
    return serialized;
  }
  const digest = NodeCrypto.createHash("sha256").update(serialized).digest("hex");
  return `sha256:${digest}`;
}

export function pullRequestSubscriptionRecord(config: PullRequestSubscriptionConfig) {
  const { author, baseBranch, includeDrafts, labels, state, viewerLogin } =
    canonicalPullRequestFilter(config.watchFilter);
  // A numbered PR without a state filter must still observe closing and merging.
  const canonical: PullRequestSubscriptionConfig = {
    host: normalizePullRequestHost(config.host),
    repository: normalizePullRequestRepository(config.repository),
    ...(config.number === undefined ? {} : { number: config.number }),
    watchFilter: {
      ...(config.number !== undefined && config.watchFilter?.state === undefined ? {} : { state }),
      includeDrafts,
      labels,
      ...(author === null ? {} : { author }),
      ...(baseBranch === null ? {} : { baseBranch }),
      ...(viewerLogin === null ? {} : { viewerLogin }),
    },
    pollIntervalMs: config.pollIntervalMs ?? DEFAULT_PULL_REQUEST_POLL_INTERVAL_MS,
  };
  return {
    config: canonical,
    targetKey: JSON.stringify(canonical),
    filterDigest: normalizePullRequestFilter(canonical),
  };
}

export const decodePullRequestSubscriptionConfigOption = Schema.decodeUnknownOption(
  PullRequestSubscriptionConfig,
);
const decodePullRequestConfigJson = Schema.decodeOption(
  Schema.fromJsonString(PullRequestSubscriptionConfig),
);
const decodeFilterJson = Schema.decodeOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
);

export function pullRequestCollectionConfig({
  targetKey,
  filterDigest,
}: {
  readonly targetKey: string;
  readonly filterDigest: string;
}): PullRequestSubscriptionConfig | undefined {
  const parts = /^(pr|repo):([^/]+)\/([^#]+?)(?:#([1-9][0-9]*))?$/.exec(targetKey);
  const config =
    parts === null
      ? decodePullRequestConfigJson(targetKey)
      : Option.flatMap(decodeFilterJson(filterDigest), (filter) =>
          decodePullRequestSubscriptionConfigOption({
            host: parts[2],
            repository: parts[3],
            ...(parts[4] === undefined ? {} : { number: Number(parts[4]) }),
            watchFilter: Object.fromEntries(
              Object.entries(filter).filter(([, value]) => value !== null),
            ),
          }),
        );
  if (Option.isNone(config) || normalizePullRequestFilter(config.value) !== filterDigest) return;
  if (parts !== null && normalizePullRequestTarget(config.value) !== targetKey) return;
  return config.value;
}

export function resolvePullRequestPollIntervalMs(
  config: Pick<PullRequestSubscriptionConfig, "pollIntervalMs">,
): number {
  return config.pollIntervalMs ?? DEFAULT_PULL_REQUEST_POLL_INTERVAL_MS;
}

export function describePullRequestSource(
  config: Pick<PullRequestSubscriptionConfig, "host" | "repository" | "number">,
): string {
  const host = normalizePullRequestHost(config.host);
  const repository = normalizePullRequestRepository(config.repository);
  return config.number !== undefined
    ? `Pull request ${host}/${repository}#${config.number}`
    : `Pull requests in ${host}/${repository}`;
}

export const pullRequestSourceDefinition = defineEnvironmentSource<PullRequestSubscriptionConfig>({
  kind: BUILTIN_OBSERVATION_SOURCE_KINDS.pullRequest,
  trustTier: "external_untrusted",
  configVersion: PULL_REQUEST_SOURCE_CONFIG_VERSION,
  configSchema: PullRequestSubscriptionConfig,
  supportedCoverageModes: ["latest_snapshot", "full_catchup"],
  normalizeTarget: normalizePullRequestTarget,
  normalizeFilter: normalizePullRequestFilter,
  reuseByConfig: true,
  describeSource: describePullRequestSource,
  admitSubscription: (sub) =>
    sub.projectId !== null &&
    sub.schedule === null &&
    sub.nextDueAt === null &&
    pullRequestCollectionConfig(sub) !== undefined,
});

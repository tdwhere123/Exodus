// @effect-diagnostics-next-line nodeBuiltinImport:off -- Canonical filter digest hashes config deterministically and synchronously.
import * as NodeCrypto from "node:crypto";
import { IssueListState, IssueTrackerKind } from "@exodus/contracts/workspace";
import { PositiveInt, TrimmedNonEmptyString } from "@exodus/contracts/protocol/identity";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS,
  defineEnvironmentSource,
} from "@exodus/observation-core/source";
import { copySorted } from "@exodus/shared/Array";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const strictStruct = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.Struct(fields).annotate({ parseOptions: { onExcessProperty: "error" } });

export const ISSUE_DEFAULT_POLL_INTERVAL_SECONDS = 300;
export const ISSUE_MIN_POLL_INTERVAL_SECONDS = 30;
export const ISSUE_MAX_POLL_INTERVAL_SECONDS = 86_400;
export const MAX_ISSUE_STATE_NAME_FILTERS = 16;
export const MAX_ISSUE_LABEL_FILTERS = 32;
export const MAX_ISSUE_ASSIGNEE_FILTERS = 32;

const IssueFilterToken = TrimmedNonEmptyString.check(Schema.isMaxLength(128));

export const IssuePollIntervalSeconds = Schema.Int.check(
  Schema.isBetween({
    minimum: ISSUE_MIN_POLL_INTERVAL_SECONDS,
    maximum: ISSUE_MAX_POLL_INTERVAL_SECONDS,
  }),
);
export type IssuePollIntervalSeconds = typeof IssuePollIntervalSeconds.Type;

export const IssueSubscriptionFilter = strictStruct({
  state: Schema.optionalKey(IssueListState),
  stateNames: Schema.optionalKey(
    Schema.Array(IssueFilterToken).check(Schema.isMaxLength(MAX_ISSUE_STATE_NAME_FILTERS)),
  ),
  labels: Schema.optionalKey(
    Schema.Array(IssueFilterToken).check(Schema.isMaxLength(MAX_ISSUE_LABEL_FILTERS)),
  ),
  assignees: Schema.optionalKey(
    Schema.Array(IssueFilterToken).check(Schema.isMaxLength(MAX_ISSUE_ASSIGNEE_FILTERS)),
  ),
});
export type IssueSubscriptionFilter = typeof IssueSubscriptionFilter.Type;

export const IssueSubscriptionConfig = strictStruct({
  tracker: IssueTrackerKind,
  host: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  scope: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  issueKey: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
  label: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  filters: Schema.optionalKey(IssueSubscriptionFilter),
  pollIntervalSeconds: Schema.optionalKey(IssuePollIntervalSeconds),
});
export type IssueSubscriptionConfig = typeof IssueSubscriptionConfig.Type;

export interface CanonicalIssueFilter {
  readonly state: IssueListState;
  readonly stateNames: ReadonlyArray<string>;
  readonly labels: ReadonlyArray<string>;
  readonly assignees: ReadonlyArray<string>;
  readonly pollIntervalSeconds: number;
}

export const decodeIssueSubscriptionConfigOption = Schema.decodeUnknownOption(
  IssueSubscriptionConfig,
  { onExcessProperty: "error" },
);

export function normalizeIssueHost(host: string | undefined | null): string | null {
  if (host === undefined || host === null) return null;
  const normalized = host.trim().toLowerCase();
  return normalized === "" ? null : normalized;
}

function normalizeTokenList(values: ReadonlyArray<string> | undefined): ReadonlyArray<string> {
  if (values === undefined || values.length === 0) return [];
  const unique = new Set<string>();
  for (const value of values) {
    const trimmed = value.trim();
    if (trimmed !== "") unique.add(trimmed);
  }
  return copySorted([...unique], (left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

export function normalizeIssueTarget(config: IssueSubscriptionConfig): string {
  const host = normalizeIssueHost(config.host) ?? "default";
  const scope = config.scope.trim();
  const issueSuffix = config.issueKey === undefined ? "" : `#${config.issueKey.trim()}`;
  return `issue:${config.tracker}:${host}:${scope}${issueSuffix}`;
}

export function canonicalizeIssueFilter(config: IssueSubscriptionConfig): CanonicalIssueFilter {
  return {
    state: config.filters?.state ?? "all",
    stateNames: normalizeTokenList(config.filters?.stateNames),
    labels: normalizeTokenList(config.filters?.labels),
    assignees: normalizeTokenList(config.filters?.assignees),
    pollIntervalSeconds: config.pollIntervalSeconds ?? ISSUE_DEFAULT_POLL_INTERVAL_SECONDS,
  };
}

export function normalizeIssueFilterDigest(config: IssueSubscriptionConfig): string {
  const canonical = canonicalizeIssueFilter(config);
  const digest = NodeCrypto.createHash("sha256")
    .update(JSON.stringify(canonical), "utf8")
    .digest("hex");
  return `issue:v1:${digest}`;
}

export function issueSubscriptionRecord(config: IssueSubscriptionConfig) {
  // The digest is one-way. Keep the complete configuration in the existing JSON target form.
  const { tracker, host, scope, issueKey, label } = config;
  const { pollIntervalSeconds, ...filters } = canonicalizeIssueFilter(config);
  const canonical: IssueSubscriptionConfig = {
    tracker,
    ...(host === undefined ? {} : { host: normalizeIssueHost(host)! }),
    scope,
    ...(issueKey === undefined ? {} : { issueKey }),
    ...(label === undefined ? {} : { label }),
    filters,
    pollIntervalSeconds,
  };
  return {
    config: canonical,
    targetKey: JSON.stringify(canonical),
    filterDigest: normalizeIssueFilterDigest(canonical),
  };
}

const decodeIssueConfigJson = Schema.decodeOption(Schema.fromJsonString(IssueSubscriptionConfig));

export function issueCollectionConfig({
  targetKey,
  filterDigest,
}: {
  readonly targetKey: string;
  readonly filterDigest: string;
}): IssueSubscriptionConfig | undefined {
  const parts = /^issue:([^:]+):(\[[^\]]+\](?::\d+)?|[^:]+):([^#]+?)(?:#([^#]+))?$/.exec(targetKey);
  const config =
    parts === null
      ? decodeIssueConfigJson(targetKey)
      : decodeIssueSubscriptionConfigOption({
          tracker: parts[1],
          ...(parts[2] === "default" ? {} : { host: parts[2] }),
          scope: parts[3],
          ...(parts[4] === undefined ? {} : { issueKey: parts[4] }),
        });
  if (Option.isNone(config) || normalizeIssueFilterDigest(config.value) !== filterDigest) return;
  if (parts !== null && normalizeIssueTarget(config.value) !== targetKey) return;
  return config.value;
}

/** A verified project supplies one host per tracker and scope. A display label never selects issues. */
export function matchesBoundIssueTarget(
  bound: IssueSubscriptionConfig,
  subscription: Parameters<typeof issueCollectionConfig>[0],
) {
  const other = issueCollectionConfig(subscription);
  return (
    other !== undefined &&
    other.tracker === bound.tracker &&
    (other.host === undefined ||
      normalizeIssueHost(other.host) === normalizeIssueHost(bound.host)) &&
    other.scope.toLowerCase() === bound.scope.toLowerCase() &&
    other.issueKey?.toLowerCase() === bound.issueKey?.toLowerCase()
  );
}

export function resolveIssuePollIntervalMs(config: IssueSubscriptionConfig): number {
  return (config.pollIntervalSeconds ?? ISSUE_DEFAULT_POLL_INTERVAL_SECONDS) * 1_000;
}

export function describeIssueSource(config: IssueSubscriptionConfig): string {
  if (config.label !== undefined) return config.label;
  const scope = config.scope.trim();
  return config.issueKey !== undefined
    ? `${config.tracker} ${scope}#${config.issueKey.trim()}`
    : `${config.tracker} ${scope}`;
}

export const issueSourceDefinition = defineEnvironmentSource<IssueSubscriptionConfig>({
  kind: BUILTIN_OBSERVATION_SOURCE_KINDS.issue,
  trustTier: "external_untrusted",
  configVersion: PositiveInt.make(1),
  configSchema: IssueSubscriptionConfig,
  supportedCoverageModes: ["latest_snapshot", "full_catchup"],
  normalizeTarget: normalizeIssueTarget,
  normalizeFilter: normalizeIssueFilterDigest,
  reuseByConfig: true,
  describeSource: describeIssueSource,
  admitSubscription: (sub) =>
    sub.projectId !== null &&
    sub.schedule === null &&
    sub.nextDueAt === null &&
    issueCollectionConfig(sub) !== undefined,
});

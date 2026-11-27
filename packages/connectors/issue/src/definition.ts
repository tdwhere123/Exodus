// @effect-diagnostics-next-line nodeBuiltinImport:off -- Canonical filter digest hashes config deterministically and synchronously.
import * as NodeCrypto from "node:crypto";
import { IssueListState, IssueTrackerKind } from "@exodus/contracts/workspace";
import { PositiveInt, TrimmedNonEmptyString } from "@exodus/contracts/protocol/identity";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS,
  defineEnvironmentSource,
} from "@exodus/observation-core/source";
import { copySorted } from "@exodus/shared/Array";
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
  describeSource: describeIssueSource,
});

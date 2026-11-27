import {
  makeIssueCollectorDriver,
  type IssueObservationReadPort,
} from "@exodus/connector-issue/collector";
import {
  IssueSubscriptionConfig,
  normalizeIssueFilterDigest,
  normalizeIssueTarget,
} from "@exodus/connector-issue/definition";
import { snapshotFromTrackerIssue } from "@exodus/connector-issue/snapshot";
import {
  makePullRequestCollectorDriver,
  PullRequestObservationReadError,
  type PullRequestObservationReadPort,
} from "@exodus/connector-pull-request/collector";
import {
  normalizePullRequestFilter,
  normalizePullRequestHost,
  normalizePullRequestRepository,
  normalizePullRequestTarget,
  PullRequestSubscriptionConfig,
} from "@exodus/connector-pull-request/definition";
import { buildPullRequestObservedSnapshot } from "@exodus/connector-pull-request/snapshot";
import type { ObservationSubscription } from "@exodus/contracts/exodus";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { WorkflowForge } from "../../workflows/WorkflowForge.ts";

const issueConfig = Schema.decodeUnknownOption(IssueSubscriptionConfig);
const issueConfigJson = Schema.decodeUnknownOption(Schema.fromJsonString(IssueSubscriptionConfig));
const prConfig = Schema.decodeUnknownOption(PullRequestSubscriptionConfig);
const prConfigJson = Schema.decodeUnknownOption(Schema.fromJsonString(PullRequestSubscriptionConfig));
const decodePullRequestFilterJson = Schema.decodeOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
);

export function issueCollectionConfig(subscription: ObservationSubscription) {
  const typed = issueConfigJson(subscription.targetKey);
  const parts = /^issue:([^:]+):(\[[^\]]+\](?::\d+)?|[^:]+):([^#]+?)(?:#([^#]+))?$/.exec(subscription.targetKey);
  const config = Option.isSome(typed) ? typed : parts === null ? Option.none() : issueConfig({
    tracker: parts[1],
    ...(parts[2] === "default" ? {} : { host: parts[2] }),
    scope: parts[3],
    ...(parts[4] === undefined ? {} : { issueKey: parts[4] }),
  });
  if (Option.isNone(config) || normalizeIssueFilterDigest(config.value) !== subscription.filterDigest) return;
  if (Option.isNone(typed) && normalizeIssueTarget(config.value) !== subscription.targetKey) return;
  return config.value;
}

function pullRequestFilter(digest: string) {
  const parsed = decodePullRequestFilterJson(digest);
  if (Option.isNone(parsed)) return null;
  return Object.fromEntries(Object.entries(parsed.value).filter(([, value]) => value !== null));
}

export function pullRequestCollectionConfig(subscription: ObservationSubscription) {
  const typed = prConfigJson(subscription.targetKey);
  const parts = /^(pr|repo):([^/]+)\/([^#]+?)(?:#([1-9][0-9]*))?$/.exec(subscription.targetKey);
  const watchFilter = pullRequestFilter(subscription.filterDigest);
  const config = Option.isSome(typed) ? typed : parts === null || watchFilter === null ? Option.none() : prConfig({
    host: parts[2],
    repository: parts[3],
    ...(parts[4] === undefined ? {} : { number: Number(parts[4]) }),
    watchFilter,
  });
  if (Option.isNone(config) || normalizePullRequestFilter(config.value) !== subscription.filterDigest) return;
  if (Option.isNone(typed) && normalizePullRequestTarget(config.value) !== subscription.targetKey) return;
  return config.value;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const unavailableIssue = { _tag: "transient_unavailable" } as const;

function issueReader(forge: WorkflowForge["Service"]): IssueObservationReadPort {
  return {
    readIssueSnapshot: Effect.fn("IssueObservation.readSnapshot")(function* (target, _cursor, budget) {
      const { projectId, tracker, host, scope, issueKey, filters } = target;
      if (projectId === null) return yield* Effect.fail({ _tag: "auth_failed" } as const);
      const listed = issueKey === null || host === null
        ? yield* forge.issues.list({
            project: projectId, state: filters.state, limit: budget.maxFacts,
          }).pipe(Effect.mapError(() => unavailableIssue))
        : [yield* forge.issues.read({ projectId, tracker, host, scope, key: issueKey }).pipe(
            Effect.mapError(() => unavailableIssue),
          )];
      const read = listed[0];
      if (issueKey !== null && host !== null && read !== undefined &&
          "writable" in read && read.writable !== true) {
        return yield* Effect.fail({ _tag: "auth_failed", reason: "Issue scope is not bound to the project" } as const);
      }
      const selected = listed.filter((issue) =>
        issue.projectId === projectId && issue.tracker === tracker && same(issue.scope, scope) &&
        (host === null || same(issue.host, host)) &&
        (issueKey === null || same(issue.key, issueKey)) &&
        (filters.stateNames.length === 0 || filters.stateNames.includes(issue.state.name)) &&
        filters.labels.every((name) => issue.labels.some((label) => same(label.name, name))) &&
        (filters.assignees.length === 0 ||
          filters.assignees.some((login) => issue.assignees.some((actor) => same(actor.login, login)))),
      );
      if (new Set(selected.map((issue) => issue.host.toLowerCase())).size > 1) {
        return yield* Effect.fail({ _tag: "invalid_config", field: "host" } as const);
      }
      const snapshots = selected.map((issue) => snapshotFromTrackerIssue(issue));
      if (snapshots.some((snapshot) => snapshot === null)) return yield* Effect.fail(unavailableIssue);
      return { snapshots: snapshots.filter((snapshot) => snapshot !== null), coverageMode: "latest_snapshot" as const };
    }),
  };
}

const failure = (reason: PullRequestObservationReadError["reason"], detail: string) =>
  new PullRequestObservationReadError({ reason, detail });

function pullRequestReader(forge: WorkflowForge["Service"]): PullRequestObservationReadPort {
  return {
    readPullRequestSnapshot: Effect.fn("PullRequestObservation.readSnapshot")(function* (target, _cursor, budget) {
      const { projectId, host, repository, number, watchFilter } = target;
      if (projectId === null) return yield* failure("auth_failed", "A project is required for collection");
      const limit = Math.min(budget.maxFacts, 16);
      const providerError = () => failure("transient_unavailable", "The project pull request read failed");
      const rows = number === undefined
        ? yield* forge.pullRequests.list({
            project: projectId, state: watchFilter?.state ?? "open", limit,
          }).pipe(Effect.mapError(providerError))
        : [];
      const matchingRows = rows.filter((row) =>
        normalizePullRequestHost(row.host) === host &&
        normalizePullRequestRepository(row.repository) === repository,
      );
      const numbers = number === undefined ? matchingRows.map((row) => row.number) : [number];
      const details = yield* Effect.forEach(numbers, (number) =>
        forge.pullRequests.read({ projectId, host, repository, number }).pipe(Effect.mapError(providerError)),
      );
      if (details.some((detail) => detail.projectId !== projectId ||
          normalizePullRequestRepository(detail.repository) !== repository)) {
        return yield* failure("auth_failed", "Pull request scope is not bound to the project");
      }
      const snapshots = details.filter((detail) =>
        (watchFilter?.includeDrafts !== false || !detail.isDraft) &&
        (watchFilter?.baseBranch === undefined || detail.baseBranch === watchFilter.baseBranch) &&
        (watchFilter?.author === undefined || same(detail.author?.login ?? "", watchFilter.author)) &&
        (watchFilter?.viewerLogin === undefined || same(detail.viewer ?? "", watchFilter.viewerLogin)) &&
        (watchFilter?.labels ?? []).every((label) => detail.labels.some(({ name }) => same(name, label))),
      ).map((detail) => {
        const row = matchingRows.find(({ number }) => number === detail.number);
        return buildPullRequestObservedSnapshot({
          host, detail, checksState: row?.checksState, reviewDecision: row?.reviewDecision,
          remarksComplete: false,
        });
      });
      return {
        snapshots, cursorToken: null, coverageMode: "latest_snapshot" as const,
        truncated: number === undefined && rows.length >= limit,
      };
    }),
  };
}

export function makeForgeObservationCollectors(forge: WorkflowForge["Service"]) {
  return {
    issue: makeIssueCollectorDriver(issueReader(forge)),
    pullRequest: makePullRequestCollectorDriver(pullRequestReader(forge)),
  };
}

import * as LinearDriver from "@exodus/issue-tracker-linear/server/driver";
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
  type PullRequestReadTarget,
} from "@exodus/connector-pull-request/collector";
import {
  normalizePullRequestFilter,
  normalizePullRequestHost,
  normalizePullRequestRepository,
  normalizePullRequestTarget,
  PullRequestSubscriptionConfig,
} from "@exodus/connector-pull-request/definition";
import {
  buildPullRequestObservedSnapshot,
  PullRequestObservedSnapshot,
} from "@exodus/connector-pull-request/snapshot";
import { ObservationBaselineSnapshot } from "@exodus/observation-core/collector";
import {
  issueTrackerBindingScopes,
  type OrchestrationProjectShell,
  type PullRequestActivity,
  type SourceControlProviderKind,
} from "@exodus/contracts/workspace";
import {
  NonNegativeInt,
  type ObservationSubscriptionId,
  type ProjectId,
} from "@exodus/contracts/protocol/identity";
import type { ObservationSubscription } from "@exodus/contracts/observation";
import type {
  ForgeObservationCredential,
  SourceControlDriverInstance,
} from "@exodus/source-control-core/server/driver";
import { IssueTrackerHost } from "@exodus/source-control-core/server/IssueTrackerHost";
import type {
  IssueTrackerApi,
  TrackerIssueSummary,
} from "@exodus/source-control-core/server/IssueTracker";
import type {
  ProviderChangeRequestActivity,
  ProviderChangeRequestDetail,
} from "@exodus/source-control-core/server/PullRequestProvider";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerSecretStore } from "../../access/secrets/ServerSecretStore.ts";
import { issueTrackerSecretName } from "../../workspace/source-control/issue/IssueTrackerHostLive.ts";
import { ProjectStoreV2 } from "../../workspace/project/store/ProjectStore.ts";
import { IssueTrackerBindingsRepository } from "../../workspace/source-control/issue/IssueTrackerBindings.ts";
import { RepositoryIdentityResolver } from "../../workspace/project/store/RepositoryIdentityResolver.ts";
import {
  ownPullRequestRepositories,
  pullRequestReadScopeKey,
} from "../../workspace/source-control/pull-request/core/pullRequestSyncKey.ts";
import { SourceControlDrivers } from "../drivers/sourceControlBuiltInDrivers.ts";
import { sourceControlDefinitions } from "../drivers/sourceControlDefinitions.ts";

const issueConfig = Schema.decodeUnknownOption(IssueSubscriptionConfig);
const issueConfigJson = Schema.decodeUnknownOption(Schema.fromJsonString(IssueSubscriptionConfig));
const prConfig = Schema.decodeUnknownOption(PullRequestSubscriptionConfig);
const prConfigJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(PullRequestSubscriptionConfig),
);
const decodePullRequestFilterJson = Schema.decodeOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
);

export function issueCollectionConfig(subscription: ObservationSubscription) {
  const typed = issueConfigJson(subscription.targetKey);
  const parts = /^issue:([^:]+):(\[[^\]]+\](?::\d+)?|[^:]+):([^#]+?)(?:#([^#]+))?$/.exec(
    subscription.targetKey,
  );
  const config = Option.isSome(typed)
    ? typed
    : parts === null
      ? Option.none()
      : issueConfig({
          tracker: parts[1],
          ...(parts[2] === "default" ? {} : { host: parts[2] }),
          scope: parts[3],
          ...(parts[4] === undefined ? {} : { issueKey: parts[4] }),
        });
  if (
    Option.isNone(config) ||
    normalizeIssueFilterDigest(config.value) !== subscription.filterDigest
  )
    return;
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
  const config = Option.isSome(typed)
    ? typed
    : parts === null || watchFilter === null
      ? Option.none()
      : prConfig({
          host: parts[2],
          repository: parts[3],
          ...(parts[4] === undefined ? {} : { number: Number(parts[4]) }),
          watchFilter,
        });
  if (
    Option.isNone(config) ||
    normalizePullRequestFilter(config.value) !== subscription.filterDigest
  )
    return;
  if (Option.isNone(typed) && normalizePullRequestTarget(config.value) !== subscription.targetKey)
    return;
  return config.value;
}

const MAX_ISSUE_LIST_PAGES = 5;
const MAX_PR_LIST_LIMIT = 16;
const MAX_PR_ACTIVITY_CONCURRENCY = 4;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const unavailableIssue = { _tag: "transient_unavailable" } as const;
const issueAuthError = {
  _tag: "auth_failed",
  reason: "Issue credential or project scope is not bound",
} as const;
const failure = (reason: PullRequestObservationReadError["reason"], detail: string) =>
  new PullRequestObservationReadError({ reason, detail });
const decodeBaselineSnapshotJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ObservationBaselineSnapshot),
);
const decodePullRequestSnapshot = Schema.decodeUnknownEffect(PullRequestObservedSnapshot);

type IssueTarget = Parameters<IssueObservationReadPort["readIssueSnapshot"]>[0];
type IssueScope = {
  readonly api: IssueTrackerApi;
  readonly host: string;
  readonly cwd: string;
  readonly scope: string;
  readonly credential: ForgeObservationCredential;
};

const pinnedIssueToken = Context.Reference<Redacted.Redacted<string> | null>(
  "@exodus/server/composition/connectors/forgeObservationCollectors/pinnedIssueToken",
  { defaultValue: () => null },
);

const makeStandaloneIssueScope = Effect.fn("ForgeObservation.makeStandaloneIssueScope")(
  function* () {
    const bindings = yield* IssueTrackerBindingsRepository;
    const secrets = yield* ServerSecretStore;
    const digest = yield* Digest.Digest;
    const api = yield* LinearDriver.make.pipe(
      Effect.provideService(IssueTrackerHost, {
        credentials: {
          get: () =>
            Effect.map(pinnedIssueToken, (token) =>
              Option.map(Option.fromNullOr(token), Redacted.value),
            ),
        },
      }),
    );
    return Effect.fn("ForgeObservation.resolveStandaloneIssueScope")(function* (
      project: OrchestrationProjectShell,
      target: IssueTarget,
    ): Effect.fn.Return<IssueScope, typeof issueAuthError> {
      const bound = (yield* bindings
        .list(project.id)
        .pipe(Effect.mapError(() => issueAuthError))).get(project.id);
      const host = api.standalone.host;
      const scope =
        bound === undefined
          ? undefined
          : issueTrackerBindingScopes(bound).find((value) => same(value, target.scope));
      if (
        bound?.tracker !== target.tracker ||
        scope === undefined ||
        (target.host !== null && !same(target.host, host)) ||
        (target.issueKey !== null &&
          !target.issueKey.toLowerCase().startsWith(`${scope.toLowerCase()}-`))
      ) {
        return yield* Effect.fail(issueAuthError);
      }
      const accountId = bound.accountId ?? null;
      const stored = yield* secrets
        .get(issueTrackerSecretName(bound.tracker, accountId))
        .pipe(Effect.mapError(() => issueAuthError));
      if (Option.isNone(stored) || stored.value.length === 0)
        return yield* Effect.fail(issueAuthError);
      const token = Redacted.make(new TextDecoder().decode(stored.value));
      const hash = yield* digest
        .digest(Digest.sha256, stored.value)
        .pipe(Effect.mapError(() => issueAuthError));
      return {
        api,
        host,
        cwd: project.workspaceRoot,
        scope,
        credential: {
          fingerprint: `${target.tracker}:${host}:${accountId ?? "default"}:${Hex.encode(hash)}`,
          use: (operation) => operation.pipe(Effect.provideService(pinnedIssueToken, token)),
        },
      };
    });
  },
);

function matchesIssueFilters(
  issue: TrackerIssueSummary,
  issueKey: string | null,
  filters: IssueTarget["filters"],
): boolean {
  return (
    (issueKey === null || same(issue.key, issueKey)) &&
    (filters.state === "all" || filters.state === issue.state.category) &&
    (filters.stateNames.length === 0 || filters.stateNames.includes(issue.state.name)) &&
    filters.labels.every((name) => issue.labels.some((label) => same(label.name, name))) &&
    (filters.assignees.length === 0 ||
      filters.assignees.some((login) => issue.assignees.some((actor) => same(actor.login, login))))
  );
}

// Untraced helper: runs within IssueObservation.readSnapshot's span and pinned credential.
const readPaginatedIssues = Effect.fnUntraced(function* (
  api: IssueTrackerApi,
  address: { readonly host: string; readonly cwd: string; readonly scope: string },
  filters: IssueTarget["filters"],
  maxFacts: number,
  initialCursor: string | null,
) {
  const selected: TrackerIssueSummary[] = [];
  const startCursor = initialCursor === null || initialCursor === "" ? undefined : initialCursor;
  const seenCursors = new Set<string>(startCursor === undefined ? [] : [startCursor]);
  let cursor: string | undefined = startCursor;
  let nextCursor: string | null = null;

  for (let pageIndex = 0; pageIndex < MAX_ISSUE_LIST_PAGES; pageIndex += 1) {
    const page: Effect.Success<ReturnType<IssueTrackerApi["listIssues"]>> = yield* api.listIssues({
      ...address,
      state: filters.state,
      involvement: "all",
      sort: "updated",
      limit: maxFacts,
      ...(filters.labels.length > 0 ? { labels: filters.labels } : {}),
      ...(filters.assignees.length === 1 ? { assignee: filters.assignees[0] } : {}),
      ...(cursor === undefined ? {} : { cursor }),
    });
    for (const issue of page.items) {
      if (matchesIssueFilters(issue, null, filters)) selected.push(issue);
    }
    nextCursor = page.nextCursor === null || page.nextCursor === "" ? null : page.nextCursor;
    if (nextCursor === null || selected.length >= maxFacts || seenCursors.has(nextCursor)) {
      if (nextCursor !== null && seenCursors.has(nextCursor)) nextCursor = null;
      break;
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  return { selected, nextCursor, truncated: nextCursor !== null };
});

function issueReader(
  resolve: (target: IssueTarget) => Effect.Effect<IssueScope, typeof issueAuthError>,
): IssueObservationReadPort {
  return {
    readIssueSnapshot: Effect.fn("IssueObservation.readSnapshot")(
      function* (target, cursor, budget) {
        const { projectId, issueKey, filters } = target;
        const { api, host, cwd, scope, credential } = yield* resolve(target);
        if (
          target.credentialScopeKey !==
          pullRequestReadScopeKey({
            projectId,
            credentialFingerprint: credential.fingerprint,
          })
        ) {
          return yield* Effect.fail(issueAuthError);
        }
        const address = { host, cwd, scope };
        const { selected, nextCursor, truncated } = yield* credential.use(
          issueKey === null
            ? readPaginatedIssues(
                api,
                address,
                filters,
                budget.maxFacts,
                cursor?.cursorToken ?? null,
              )
            : api.getIssue({ ...address, key: issueKey }).pipe(
                Effect.map((issue) => ({
                  selected: matchesIssueFilters(issue, issueKey, filters) ? [issue] : [],
                  nextCursor: null as string | null,
                  truncated: false,
                })),
                Effect.catchTags({
                  IssueTrackerError: (error) =>
                    error.reason === "not-found"
                      ? Effect.succeed({
                          selected: [],
                          nextCursor: null as string | null,
                          truncated: false,
                        })
                      : Effect.fail(error),
                }),
              ),
        );
        const snapshots = selected.map((issue) => snapshotFromTrackerIssue(issue));
        if (snapshots.some((snapshot) => snapshot === null))
          return yield* Effect.fail(unavailableIssue);
        return {
          snapshots: snapshots.filter((snapshot) => snapshot !== null),
          coverageMode: "latest_snapshot" as const,
          nextCursorToken: nextCursor,
          ...(truncated
            ? {
                truncated: true,
                truncationReason:
                  "Issue listing exceeded pagination budget before reading all pages",
              }
            : {}),
        };
      },
    ),
  };
}

type PullRequestScope = {
  readonly api: NonNullable<SourceControlDriverInstance["pullRequests"]>;
  readonly project: OrchestrationProjectShell;
  readonly credential: ForgeObservationCredential;
};

function matchesPullRequestFilter(
  detail: ProviderChangeRequestDetail,
  watchFilter: PullRequestReadTarget["watchFilter"],
  viewer: string | null,
): boolean {
  return (
    (watchFilter?.state === undefined ||
      watchFilter.state === "all" ||
      detail.state === watchFilter.state) &&
    (watchFilter?.includeDrafts !== false || !detail.isDraft) &&
    (watchFilter?.baseBranch === undefined || detail.baseBranch === watchFilter.baseBranch) &&
    (watchFilter?.author === undefined || same(detail.author?.login ?? "", watchFilter.author)) &&
    (watchFilter?.viewerLogin === undefined || same(viewer ?? "", watchFilter.viewerLogin)) &&
    (watchFilter?.labels ?? []).every((label) =>
      detail.labels.some(({ name }) => same(name, label)),
    )
  );
}

function toPullRequestActivity(activity: ProviderChangeRequestActivity): PullRequestActivity {
  return {
    ...(activity.author === undefined ? {} : { author: activity.author }),
    ...(activity.reviewers === undefined ? {} : { reviewers: activity.reviewers }),
    comments: activity.comments,
    commentCount: NonNegativeInt.make(Math.max(0, Math.trunc(activity.commentCount))),
    commentsTruncated: activity.commentsTruncated,
    ...(activity.reviewThreadsTruncated === undefined
      ? {}
      : { reviewThreadsTruncated: activity.reviewThreadsTruncated }),
    reviewThreads: activity.reviewThreads,
    ...(activity.overviewThreads === undefined
      ? {}
      : { overviewThreads: activity.overviewThreads }),
    commits: activity.commits,
    ...(activity.reactions === undefined ? {} : { reactions: activity.reactions }),
  };
}

function makePersistedPullRequestBaselineReader(sql: SqlClient.SqlClient) {
  const query = Effect.fn("PullRequestObservation.readPersistedBaselines")(function* (
    subscriptionId: ObservationSubscriptionId,
  ) {
    const [row] = yield* sql<{ payload: string }>`
      SELECT e.payload_json AS payload FROM exodus_observation_baselines b
      JOIN exodus_observation_subscriptions s
        ON s.subscription_id = b.subscription_id AND s.collection_generation = b.collection_generation
      JOIN exodus_observation_changes c ON c.event_id = b.event_id
      JOIN exodus_observation_events e ON e.event_id = b.event_id
      JOIN exodus_source_refs r ON r.source_id = e.source_id
      WHERE b.subscription_id = ${subscriptionId} AND r.deleted_at IS NULL
      ORDER BY c.sequence DESC LIMIT 1
    `;
    if (row === undefined) return null;
    const baseline = yield* decodeBaselineSnapshotJson(row.payload);
    return yield* Effect.forEach(baseline.entities, (entity) =>
      decodePullRequestSnapshot(entity.state),
    );
  });
  return (subscriptionId: ObservationSubscriptionId) =>
    query(subscriptionId).pipe(Effect.orElseSucceed(() => null));
}

function pullRequestReader(
  resolve: (
    target: PullRequestReadTarget,
  ) => Effect.Effect<PullRequestScope, PullRequestObservationReadError>,
  readPersistedBaselines?: PullRequestObservationReadPort["readPersistedBaselines"],
): PullRequestObservationReadPort {
  return {
    ...(readPersistedBaselines === undefined ? {} : { readPersistedBaselines }),
    readPullRequestSnapshot: Effect.fn("PullRequestObservation.readSnapshot")(
      function* (target, _cursor, budget) {
        const { projectId, host, repository, number, watchFilter } = target;
        const { api, project, credential } = yield* resolve(target);
        if (
          target.credentialScopeKey !==
          pullRequestReadScopeKey({
            projectId,
            credentialFingerprint: credential.fingerprint,
          })
        ) {
          return yield* failure("auth_failed", "Pull request credential scope no longer matches");
        }
        const address = { cwd: project.workspaceRoot, host, repository };
        const limit = Math.min(budget.maxFacts, MAX_PR_LIST_LIMIT);
        const { page, filteredDetails, activities } = yield* credential.use(
          Effect.gen(function* () {
            const viewer =
              watchFilter?.viewerLogin === undefined ? null : yield* api.getViewer(address);
            const page =
              number === undefined
                ? yield* api.listChangeRequests({
                    ...address,
                    state: watchFilter?.state ?? "open",
                    involvement: "all",
                    viewer: viewer ?? "",
                    limit,
                  })
                : null;
            const numbers =
              number === undefined ? (page?.items ?? []).map((row) => row.number) : [number];
            const details = yield* Effect.forEach(numbers, (number) =>
              api.getChangeRequest({ ...address, number }),
            );
            const filteredDetails = details.filter((detail) =>
              matchesPullRequestFilter(detail, watchFilter, viewer),
            );
            const activities = yield* Effect.forEach(
              filteredDetails,
              (detail) =>
                typeof api.getChangeRequestActivity === "function"
                  ? api
                      .getChangeRequestActivity({ ...address, number: detail.number })
                      .pipe(Effect.map(toPullRequestActivity))
                  : Effect.succeed(null),
              { concurrency: MAX_PR_ACTIVITY_CONCURRENCY },
            );
            return { page, filteredDetails, activities };
          }),
        );
        const snapshots = filteredDetails.map(
          ({ headSha, mergeCommitSha, mergedBy, ...detail }, index) => {
            const row = page?.items.find(({ number }) => number === detail.number);
            const activity = activities[index] ?? null;
            return buildPullRequestObservedSnapshot({
              host,
              detail: {
                ...detail,
                projectId: project.id,
                projectTitle: project.title,
                workspaceRoot: project.workspaceRoot,
                provider: api.kind,
                capabilities: api.capabilities,
                repository,
                ...(headSha ? { headSha } : {}),
                ...(mergeCommitSha ? { mergeCommitSha } : {}),
                ...(mergedBy ? { mergedBy } : {}),
              },
              ...(activity === null ? { remarksComplete: false } : { activity }),
              checksState: row?.checksState ?? detail.checksState,
              reviewDecision: row?.reviewDecision ?? detail.reviewDecision,
            });
          },
        );
        return {
          snapshots,
          cursorToken: null,
          coverageMode: "latest_snapshot" as const,
          truncated: page !== null && page.truncated,
        };
      },
    ),
  };
}

export const makeForgeObservationCollectors = Effect.fn("ForgeObservation.makeCollectors")(
  function* () {
    const projects = yield* ProjectStoreV2;
    const repositories = yield* RepositoryIdentityResolver;
    // The server supplies the shared registry. Isolated runtimes can omit forge drivers.
    const drivers = yield* Effect.serviceOption(SourceControlDrivers);
    const sqlOption = yield* Effect.serviceOption(SqlClient.SqlClient);
    const readPersistedBaselines = Option.isSome(sqlOption)
      ? makePersistedPullRequestBaselineReader(sqlOption.value)
      : undefined;
    const linearScope = yield* makeStandaloneIssueScope();
    const driver = (kind: string) =>
      Option.match(drivers, {
        onNone: () => Effect.undefined,
        onSome: (registry) =>
          registry
            .get(kind as SourceControlProviderKind)
            .pipe(Effect.map((entry) => entry?.instance)),
      });

    const getProject = (id: ProjectId | null) =>
      id === null
        ? Effect.succeed(null)
        : projects.getShell(id).pipe(
            Effect.map(Option.getOrNull),
            Effect.orElseSucceed(() => null),
          );
    const issueScope = Effect.fn("ForgeObservation.resolveIssueScope")(function* (
      target: IssueTarget,
    ) {
      const project = yield* getProject(target.projectId);
      if (project === null) return yield* Effect.fail(issueAuthError);
      if (target.tracker === "linear") return yield* linearScope(project, target);
      const identity = yield* repositories.resolve(project.workspaceRoot, { refresh: true });
      const matches = sourceControlDefinitions
        .issueBindings(identity)
        .filter(
          (binding) =>
            String(binding.tracker) === String(target.tracker) &&
            same(binding.scope, target.scope) &&
            (target.host === null || same(binding.host, target.host)),
        );
      const [binding] = matches;
      const active = yield* driver(target.tracker);
      if (
        binding === undefined ||
        matches.length !== 1 ||
        active?.issues === undefined ||
        active.observationCredential === undefined
      ) {
        return yield* Effect.fail(issueAuthError);
      }
      const credential = yield* active.observationCredential(binding.host);
      if (credential === null) return yield* Effect.fail(issueAuthError);
      return {
        api: active.issues,
        host: binding.host,
        cwd: project.workspaceRoot,
        scope: binding.scope,
        credential,
      };
    });

    const pullRequestScope = Effect.fn("ForgeObservation.resolvePullRequestScope")(function* (
      target: PullRequestReadTarget,
    ) {
      const project = yield* getProject(target.projectId);
      if (project === null)
        return yield* failure("auth_failed", "A live project is required for collection");
      const identity = yield* repositories.resolve(project.workspaceRoot, { refresh: true });
      const kind = identity?.provider;
      const active = kind === undefined ? undefined : yield* driver(kind);
      if (
        active?.pullRequests == null ||
        active.observationCredential === undefined ||
        !ownPullRequestRepositories(identity).some(
          ({ key }) =>
            normalizePullRequestHost(key.host) === target.host &&
            normalizePullRequestRepository(key.repository) === target.repository,
        )
      ) {
        return yield* failure(
          "auth_failed",
          "Pull request credential or project scope is not bound",
        );
      }
      const credential = yield* active.observationCredential(target.host);
      if (credential === null)
        return yield* failure("auth_failed", "Pull request credential unavailable");
      return { api: active.pullRequests, project, credential };
    });
    return {
      issue: makeIssueCollectorDriver(issueReader(issueScope)),
      pullRequest: makePullRequestCollectorDriver(
        pullRequestReader(pullRequestScope, readPersistedBaselines),
      ),
    };
  },
);

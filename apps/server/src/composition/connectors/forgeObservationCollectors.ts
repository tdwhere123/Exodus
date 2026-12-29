import * as LinearDriver from "@exodus/issue-tracker-linear/server/driver";
import {
  makeIssueCollectorDriver,
  type IssueObservationReadPort,
  type IssueObservationReadTarget,
} from "@exodus/connector-issue/collector";
import {
  decodeIssueSubscriptionConfigOption,
  issueCollectionConfig,
  issueSubscriptionRecord,
  matchesBoundIssueTarget,
  normalizeIssueHost,
} from "@exodus/connector-issue/definition";
import {
  normalizeObservationInstant,
  snapshotFromTrackerIssue,
} from "@exodus/connector-issue/snapshot";
import {
  makePullRequestCollectorDriver,
  PullRequestObservationReadError,
  type PullRequestObservationReadPort,
  type PullRequestReadTarget,
} from "@exodus/connector-pull-request/collector";
import {
  decodePullRequestSubscriptionConfigOption,
  normalizePullRequestHost,
  normalizePullRequestRepository,
  pullRequestCollectionConfig,
  pullRequestSubscriptionRecord,
} from "@exodus/connector-pull-request/definition";
import {
  buildPullRequestObservedSnapshot,
  PullRequestObservedSnapshot,
} from "@exodus/connector-pull-request/snapshot";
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
import { forgeSourceKind, type ObservationSubscription } from "@exodus/contracts/observation";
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

import {
  readIssueLedgerCheckpoint,
  readVisibleObservationBaseline,
} from "../../observation/feed/ObservationFeedLive.ts";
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
const decodePullRequestSnapshot = Schema.decodeUnknownEffect(PullRequestObservedSnapshot);

type IssueTarget = Pick<
  IssueObservationReadTarget,
  "projectId" | "host" | "scope" | "tracker" | "issueKey"
>;
type PullRequestTarget = Pick<PullRequestReadTarget, "projectId" | "host" | "repository">;

function credentialScopeKey(projectId: ProjectId | null, credential: ForgeObservationCredential) {
  return pullRequestReadScopeKey({ projectId, credentialFingerprint: credential.fingerprint });
}

function stored(subscription: ObservationSubscription) {
  switch (forgeSourceKind(subscription.sourceKind)) {
    case "issue":
      return issueCollectionConfig(subscription);
    case "pull_request":
      return pullRequestCollectionConfig(subscription);
  }
}

export function forgeBinding({
  config,
  targetKey,
}: ReturnType<typeof issueSubscriptionRecord | typeof pullRequestSubscriptionRecord>) {
  return {
    targetKey,
    matchesTarget(other: ObservationSubscription) {
      if ("tracker" in config) return matchesBoundIssueTarget(config, other);
      const pr = pullRequestCollectionConfig(other);
      return pr !== undefined && pullRequestSubscriptionRecord(pr).targetKey === targetKey;
    },
  };
}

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
  filters: IssueObservationReadTarget["filters"],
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
  filters: IssueObservationReadTarget["filters"],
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
    // A repeated continuation cannot certify the end of a filter rebuild.
    if (nextCursor !== null && seenCursors.has(nextCursor))
      return yield* Effect.fail(unavailableIssue);
    if (nextCursor === null || selected.length >= maxFacts) break;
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
        if (target.credentialScopeKey !== credentialScopeKey(projectId, credential)) {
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
        const current = yield* resolve(target);
        if (
          current.cwd !== cwd ||
          current.host !== host ||
          current.scope !== scope ||
          credentialScopeKey(projectId, current.credential) !== target.credentialScopeKey
        ) {
          return yield* Effect.fail(issueAuthError);
        }
        const snapshots = selected.map((issue) => {
          const snapshot = snapshotFromTrackerIssue(issue);
          const createdAt = normalizeObservationInstant(issue.createdAt);
          return snapshot && createdAt ? { ...snapshot, createdAt } : null;
        });
        if (snapshots.some((snapshot) => snapshot === null))
          return yield* Effect.fail(unavailableIssue);
        return {
          binding: { host, scope },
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
  return (subscriptionId: ObservationSubscriptionId) =>
    readVisibleObservationBaseline(subscriptionId).pipe(
      Effect.flatMap((baseline) =>
        baseline === null
          ? Effect.succeed(null)
          : Effect.forEach(baseline.entities, (entity) => decodePullRequestSnapshot(entity.state)),
      ),
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.orElseSucceed(() => null),
    );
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
        if (target.credentialScopeKey !== credentialScopeKey(projectId, credential)) {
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
        const current = yield* resolve(target);
        if (
          current.project.workspaceRoot !== project.workspaceRoot ||
          current.api.kind !== api.kind ||
          credentialScopeKey(projectId, current.credential) !== target.credentialScopeKey
        ) {
          return yield* failure("auth_failed", "Pull request scope changed during collection");
        }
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
            String(binding.tracker) === String(target.tracker) && same(binding.scope, target.scope),
        );
      const [binding] = matches;
      const active = yield* driver(target.tracker);
      if (
        binding === undefined ||
        matches.length !== 1 ||
        (target.host !== null && !same(binding.host, target.host)) ||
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
      target: PullRequestTarget,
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
    const prepare = Effect.fn("ForgeObservation.prepare")(
      function* (input: {
        readonly projectId: ProjectId;
        readonly sourceKind: "issue" | "pull_request";
        readonly config: unknown;
      }) {
        const { projectId } = input;
        if (input.sourceKind === "issue") {
          const decoded = decodeIssueSubscriptionConfigOption(input.config);
          if (Option.isNone(decoded)) return;
          const config = decoded.value;
          const { host, scope, credential } = yield* issueScope({
            projectId,
            tracker: config.tracker,
            host: normalizeIssueHost(config.host),
            scope: config.scope,
            issueKey: config.issueKey ?? null,
          });
          return {
            ...issueSubscriptionRecord({ ...config, host, scope }),
            credentialScopeKey: credentialScopeKey(projectId, credential),
          };
        }
        const decoded = decodePullRequestSubscriptionConfigOption(input.config);
        if (Option.isNone(decoded)) return;
        const config = decoded.value;
        const { credential } = yield* pullRequestScope({
          projectId,
          host: normalizePullRequestHost(config.host),
          repository: normalizePullRequestRepository(config.repository),
        });
        return {
          ...pullRequestSubscriptionRecord(config),
          credentialScopeKey: credentialScopeKey(projectId, credential),
        };
      },
      Effect.orElseSucceed(() => undefined),
    );
    const verify = Effect.fn("ForgeObservation.verify")(function* (
      subscription: ObservationSubscription,
    ) {
      const config = stored(subscription);
      if (config === undefined || subscription.projectId === null) return;
      const current = yield* prepare({
        projectId: subscription.projectId,
        sourceKind: "tracker" in config ? "issue" : "pull_request",
        config,
      });
      if (!current || current.credentialScopeKey !== subscription.credentialScopeKey) return;
      return forgeBinding(current);
    });
    return {
      source: { prepare, verify, stored },
      issue: makeIssueCollectorDriver(issueReader(issueScope), readIssueLedgerCheckpoint),
      pullRequest: makePullRequestCollectorDriver(
        pullRequestReader(pullRequestScope, readPersistedBaselines),
      ),
    };
  },
);

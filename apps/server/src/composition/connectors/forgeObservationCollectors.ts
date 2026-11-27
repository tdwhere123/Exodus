import * as LinearDriver from "@exodus/issue-tracker-linear/server/driver";
import { makeIssueCollectorDriver, type IssueObservationReadPort } from "@exodus/connector-issue/collector";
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
import { buildPullRequestObservedSnapshot } from "@exodus/connector-pull-request/snapshot";
import {
  issueTrackerBindingScopes,
  type OrchestrationProjectShell,
} from "@exodus/contracts/workspace";
import type { ProjectId } from "@exodus/contracts/protocol/identity";
import type { ObservationSubscription } from "@exodus/contracts/observation";
import type { ForgeObservationCredential, SourceControlDriverInstance } from "@exodus/source-control-core/server/driver";
import { IssueTrackerHost } from "@exodus/source-control-core/server/IssueTrackerHost";
import type { IssueTrackerApi, TrackerIssueSummary } from "@exodus/source-control-core/server/IssueTracker";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { ServerSecretStore } from "../../access/secrets/ServerSecretStore.ts";
import { issueTrackerSecretName } from "../../workspace/source-control/issue/IssueTrackerHostLive.ts";
import { ProjectStoreV2 } from "../../workspace/project/store/ProjectStore.ts";
import { IssueTrackerBindingsRepository } from "../../workspace/source-control/issue/IssueTrackerBindings.ts";
import { RepositoryIdentityResolver } from "../../workspace/project/store/RepositoryIdentityResolver.ts";
import { ownPullRequestRepositories, pullRequestReadScopeKey } from "../../workspace/source-control/pull-request/core/pullRequestSyncKey.ts";
import { SourceControlDrivers } from "../drivers/sourceControlBuiltInDrivers.ts";
import { sourceControlDefinitions } from "../drivers/sourceControlDefinitions.ts";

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
const issueAuthError = { _tag: "auth_failed", reason: "Issue credential or project scope is not bound" } as const;
const failure = (reason: PullRequestObservationReadError["reason"], detail: string) =>
  new PullRequestObservationReadError({ reason, detail });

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

const makeStandaloneIssueScope = Effect.fn("ForgeObservation.makeStandaloneIssueScope")(function* () {
  const bindings = yield* IssueTrackerBindingsRepository;
  const secrets = yield* ServerSecretStore;
  const digest = yield* Digest.Digest;
  const api = yield* LinearDriver.make.pipe(Effect.provideService(IssueTrackerHost, {
    credentials: {
      get: () => Effect.map(pinnedIssueToken, (token) => Option.map(Option.fromNullOr(token), Redacted.value)),
    },
  }));
  return Effect.fn("ForgeObservation.resolveStandaloneIssueScope")(function* (
    project: OrchestrationProjectShell,
    target: IssueTarget,
  ): Effect.fn.Return<IssueScope, typeof issueAuthError> {
    const bound = (yield* bindings.list(project.id).pipe(Effect.mapError(() => issueAuthError))).get(project.id);
    const host = api.standalone.host;
    const scope = bound === undefined
      ? undefined
      : issueTrackerBindingScopes(bound).find((value) => same(value, target.scope));
    if (bound?.tracker !== target.tracker || scope === undefined ||
        (target.host !== null && !same(target.host, host)) ||
        (target.issueKey !== null && !target.issueKey.toLowerCase().startsWith(`${scope.toLowerCase()}-`))) {
      return yield* Effect.fail(issueAuthError);
    }
    const accountId = bound.accountId ?? null;
    const stored = yield* secrets.get(issueTrackerSecretName(bound.tracker, accountId)).pipe(
      Effect.mapError(() => issueAuthError),
    );
    if (Option.isNone(stored) || stored.value.length === 0) return yield* Effect.fail(issueAuthError);
    const token = Redacted.make(new TextDecoder().decode(stored.value));
    const hash = yield* digest.digest(Digest.sha256, stored.value).pipe(Effect.mapError(() => issueAuthError));
    return {
      api, host, cwd: project.workspaceRoot, scope,
      credential: {
        fingerprint: `${target.tracker}:${host}:${accountId ?? "default"}:${Hex.encode(hash)}`,
        use: (operation) => operation.pipe(Effect.provideService(pinnedIssueToken, token)),
      },
    };
  });
});

function issueReader(
  resolve: (target: IssueTarget) => Effect.Effect<IssueScope, typeof issueAuthError>,
): IssueObservationReadPort {
  return {
    readIssueSnapshot: Effect.fn("IssueObservation.readSnapshot")(function* (target, _cursor, budget) {
      const { projectId, issueKey, filters } = target;
      const { api, host, cwd, scope, credential } = yield* resolve(target);
      if (target.credentialScopeKey !== pullRequestReadScopeKey({
        projectId, credentialFingerprint: credential.fingerprint,
      })) {
        return yield* Effect.fail(issueAuthError);
      }
      const address = { host, cwd, scope };
      const issues: ReadonlyArray<TrackerIssueSummary> = yield* credential.use(
        issueKey === null
          ? api.listIssues({
              ...address, state: filters.state, involvement: "all", sort: "updated",
              limit: budget.maxFacts,
            }).pipe(Effect.map(({ items }) => items))
          : api.getIssue({ ...address, key: issueKey }).pipe(
              Effect.map((issue) => [issue]),
              Effect.catchTags({
                IssueTrackerError: (error) =>
                  error.reason === "not-found" ? Effect.succeed([]) : Effect.fail(error),
              }),
            ),
      );
      const selected = issues.filter((issue) =>
        (issueKey === null || same(issue.key, issueKey)) &&
        (filters.state === "all" || filters.state === issue.state.category) &&
        (filters.stateNames.length === 0 || filters.stateNames.includes(issue.state.name)) &&
        filters.labels.every((name) => issue.labels.some((label) => same(label.name, name))) &&
        (filters.assignees.length === 0 ||
          filters.assignees.some((login) => issue.assignees.some((actor) => same(actor.login, login)))),
      );
      const snapshots = selected.map((issue) => snapshotFromTrackerIssue(issue));
      if (snapshots.some((snapshot) => snapshot === null)) return yield* Effect.fail(unavailableIssue);
      return { snapshots: snapshots.filter((snapshot) => snapshot !== null), coverageMode: "latest_snapshot" as const };
    }),
  };
}

type PullRequestScope = {
  readonly api: NonNullable<SourceControlDriverInstance["pullRequests"]>;
  readonly project: OrchestrationProjectShell;
  readonly credential: ForgeObservationCredential;
};

function pullRequestReader(
  resolve: (target: PullRequestReadTarget) => Effect.Effect<PullRequestScope, PullRequestObservationReadError>,
): PullRequestObservationReadPort {
  return {
    readPullRequestSnapshot: Effect.fn("PullRequestObservation.readSnapshot")(function* (target, _cursor, budget) {
      const { projectId, host, repository, number, watchFilter } = target;
      const { api, project, credential } = yield* resolve(target);
      if (target.credentialScopeKey !== pullRequestReadScopeKey({
        projectId, credentialFingerprint: credential.fingerprint,
      })) {
        return yield* failure("auth_failed", "Pull request credential scope no longer matches");
      }
      const address = { cwd: project.workspaceRoot, host, repository };
      const limit = Math.min(budget.maxFacts, 16);
      const { page, details, viewer } = yield* credential.use(Effect.gen(function* () {
        const viewer = watchFilter?.viewerLogin === undefined ? null : yield* api.getViewer(address);
        const page = number === undefined
          ? yield* api.listChangeRequests({
              ...address, state: watchFilter?.state ?? "open", involvement: "all", viewer: viewer ?? "", limit,
            })
          : null;
        const numbers = number === undefined ? (page?.items ?? []).map((row) => row.number) : [number];
        const details = yield* Effect.forEach(numbers, (number) => api.getChangeRequest({ ...address, number }));
        return { page, details, viewer };
      }));
      const snapshots = details.filter((detail) =>
        (watchFilter?.includeDrafts !== false || !detail.isDraft) &&
        (watchFilter?.baseBranch === undefined || detail.baseBranch === watchFilter.baseBranch) &&
        (watchFilter?.author === undefined || same(detail.author?.login ?? "", watchFilter.author)) &&
        (watchFilter?.viewerLogin === undefined || same(viewer ?? "", watchFilter.viewerLogin)) &&
        (watchFilter?.labels ?? []).every((label) => detail.labels.some(({ name }) => same(name, label))),
      ).map(({ headSha, mergeCommitSha, mergedBy, ...detail }) => {
        const row = page?.items.find(({ number }) => number === detail.number);
        return buildPullRequestObservedSnapshot({
          host,
          detail: {
            ...detail, projectId: project.id, projectTitle: project.title,
            workspaceRoot: project.workspaceRoot, provider: api.kind, capabilities: api.capabilities,
            repository,
            ...(headSha ? { headSha } : {}),
            ...(mergeCommitSha ? { mergeCommitSha } : {}),
            ...(mergedBy ? { mergedBy } : {}),
          },
          checksState: row?.checksState ?? detail.checksState,
          reviewDecision: row?.reviewDecision ?? detail.reviewDecision,
          remarksComplete: false,
        });
      });
      return {
        snapshots, cursorToken: null, coverageMode: "latest_snapshot" as const,
        truncated: page !== null && (page.truncated || page.items.length >= limit),
      };
    }),
  };
}

export const makeForgeObservationCollectors = Effect.fn("ForgeObservation.makeCollectors")(function* () {
  const projects = yield* ProjectStoreV2;
  const repositories = yield* RepositoryIdentityResolver;
  // The server supplies the shared registry. Isolated runtimes can omit forge drivers.
  const drivers = Option.getOrElse(yield* Effect.serviceOption(SourceControlDrivers), () => []);
  const linearScope = yield* makeStandaloneIssueScope();
  const driver = (kind: string) => drivers.find(({ driver }) => driver.kind === kind)?.instance;

  const getProject = (id: ProjectId | null) => id === null
    ? Effect.succeed(null)
    : projects.getShell(id).pipe(Effect.map(Option.getOrNull), Effect.orElseSucceed(() => null));
  const issueScope = Effect.fn("ForgeObservation.resolveIssueScope")(function* (target: IssueTarget) {
    const project = yield* getProject(target.projectId);
    if (project === null) return yield* Effect.fail(issueAuthError);
    if (target.tracker === "linear") return yield* linearScope(project, target);
    const identity = yield* repositories.resolve(project.workspaceRoot, { refresh: true });
    const matches = sourceControlDefinitions.issueBindings(identity).filter((binding) =>
      String(binding.tracker) === String(target.tracker) && same(binding.scope, target.scope) &&
      (target.host === null || same(binding.host, target.host)),
    );
    const [binding] = matches;
    const active = driver(target.tracker);
    if (binding === undefined || matches.length !== 1 ||
        active?.issues === undefined || active.observationCredential === undefined) {
      return yield* Effect.fail(issueAuthError);
    }
    const credential = yield* active.observationCredential(binding.host);
    if (credential === null) return yield* Effect.fail(issueAuthError);
    return { api: active.issues, host: binding.host, cwd: project.workspaceRoot, scope: binding.scope, credential };
  });

  const pullRequestScope = Effect.fn("ForgeObservation.resolvePullRequestScope")(function* (target: PullRequestReadTarget) {
    const project = yield* getProject(target.projectId);
    if (project === null) return yield* failure("auth_failed", "A live project is required for collection");
    const identity = yield* repositories.resolve(project.workspaceRoot, { refresh: true });
    const kind = identity?.provider;
    const active = kind === undefined ? undefined : driver(kind);
    if (active?.pullRequests == null || active.observationCredential === undefined ||
        !ownPullRequestRepositories(identity).some(({ key }) =>
          normalizePullRequestHost(key.host) === target.host &&
          normalizePullRequestRepository(key.repository) === target.repository,
        )) {
      return yield* failure("auth_failed", "Pull request credential or project scope is not bound");
    }
    const credential = yield* active.observationCredential(target.host);
    if (credential === null) return yield* failure("auth_failed", "Pull request credential unavailable");
    return { api: active.pullRequests, project, credential };
  });
  return {
    issue: makeIssueCollectorDriver(issueReader(issueScope)),
    pullRequest: makePullRequestCollectorDriver(pullRequestReader(pullRequestScope)),
  };
});

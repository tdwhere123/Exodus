import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { PositiveInt, TrimmedNonEmptyString } from "@exodus/contracts/protocol/identity";
import * as GitHubPullRequestEvents from "./gitHubPullRequestEvents.ts";
import * as GitHubRequestPolicy from "../api/GitHubRequestPolicy.ts";
import * as GitHubGraphQlClient from "../api/gitHubGraphQlClient.ts";
import { RoutingIdentityViewer } from "./gitHubPullRequestQueries.ts";
import * as SourceControlRateLimit from "@exodus/source-control-core/server/SourceControlRateLimit";
import {
  GitHubViewerLoginUnavailableError,
  GitHubPullRequestApi,
  type PullRequestService,
} from "./api/contracts.ts";
import { isDecodeError, makeTransport, type Transport } from "./api/transport.ts";
import { makeListing, makeSearch, makeStatistics } from "./api/listing.ts";
import { makeDetail, makeSummaries, makeActivity, makeStacks } from "./api/detail.ts";
import { makeWorkflows, makeCheckLogs, makeCheckReruns } from "./api/workflows.ts";
import { makeActions } from "./api/actions.ts";
import { makeFileContents, makeDiff, makeFileState } from "./api/files.ts";
import { makeThreadPage, makeThreads, makeReviewSubmission, makeEdits } from "./api/reviews.ts";
import { makeReviewers, makeLabels, makeReferences } from "./api/repository.ts";

export {
  GitHubPullRequestReadError,
  GitHubViewerLoginUnavailableError,
  GitHubDiffCursorError,
  GitHubDiffCommitError,
  GitHubDiffRevisionsUnavailableError,
  GitHubDiffFileContentsUnavailableError,
  GitHubRepositorySelectorError,
  GitHubSubjectScopeError,
  GitHubWorkflowApprovalRefusedError,
  GitHubWorkflowApprovalHeadUnavailableError,
  GitHubWorkflowApprovalHeadChangedError,
  GitHubBranchDeletionRefusedError,
  type GitHubPullRequestApiError,
  type GitHubPullRequestListBatch,
  type GitHubPullRequestStat,
  type GitHubPullRequestSearchBatch,
  type GitHubPullRequestDiffSlice,
  type GitHubPullRequestFilesViewed,
  type GitHubPullRequestFileStats,
  GitHubPullRequestApi,
} from "./api/contracts.ts";
export { NODE_ID_CACHE_CAPACITY } from "./api/transport.ts";

function makeRouting({ api, client, appAccess }: Transport) {
  const routingIdentities = new Map<
    string,
    {
      at: number;
      value: { accountId: string; viewer: string };
    }
  >();
  const identityLocks = new Map<string, { gate: Semaphore.Semaphore; users: number }>();
  const RoutingIdentity = Schema.Struct({
    id: PositiveInt,
    login: TrimmedNonEmptyString,
  });
  const decodeRoutingIdentity = Schema.decodeUnknownEffect(Schema.fromJsonString(RoutingIdentity));
  const decodeViewerIdentity = Schema.decodeUnknownEffect(RoutingIdentity);
  const captureVerifiedCredential = Effect.fn("GitHubPullRequestApi.captureVerifiedCredential")(
    function* (input: {
      readonly cwd: string;
      readonly host: string;
      readonly repository?: string;
    }) {
      const unavailable = () => new GitHubViewerLoginUnavailableError({ cwd: input.cwd });
      const host = input.host.toLowerCase();
      // A pinned credential is never handed on to another, so pick one that reaches the repository.
      const { token, fingerprint: key } =
        input.repository === undefined
          ? yield* api.credential(host)
          : yield* appAccess.credentialFor(host, input.repository);
      const credential = { host, token, credentialFingerprint: key };
      return yield* Effect.acquireUseRelease(
        Effect.sync(() => {
          const lock = identityLocks.get(key) ?? { gate: Semaphore.makeUnsafe(1), users: 0 };
          lock.users++;
          identityLocks.set(key, lock);
          return lock;
        }),
        (lock) =>
          lock.gate.withPermit(
            Effect.gen(function* () {
              const now = yield* Clock.currentTimeMillis;
              const cached = routingIdentities.get(key);
              if (cached !== undefined && now - cached.at < 10 * 60_000)
                return { ...credential, ...cached.value };
              // Pin verification so an auth switch cannot poison its cache entry.
              const identity = yield* api
                .rest({ host, operation: "getRoutingIdentity", path: "user", allowReserve: true })
                .pipe(
                  Effect.flatMap((response) =>
                    decodeRoutingIdentity(response.body).pipe(Effect.mapError(unavailable)),
                  ),
                  Effect.catchTags({
                    // The enclosing operation owns the span for this inline handler.
                    GitHubApiResponseError: Effect.fnUntraced(function* (error) {
                      if (error.status !== 403) return yield* error;
                      const { viewer } = yield* client.execute(RoutingIdentityViewer, {}).pipe(
                        GitHubGraphQlClient.call({
                          host,
                          operation: "getRoutingIdentity",
                          allowReserve: true,
                        }),
                        Effect.catchIf(isDecodeError, () => Effect.fail(unavailable())),
                      );
                      return yield* decodeViewerIdentity({
                        id: viewer.databaseId,
                        login: viewer.login,
                      }).pipe(Effect.mapError(unavailable));
                    }),
                  }),
                  Effect.provideService(GitHubRequestPolicy.PinnedGitHubCredential, credential),
                  Effect.provideService(SourceControlRateLimit.CredentialScope, key),
                );
              const value = { accountId: String(identity.id), viewer: identity.login };
              if (routingIdentities.size >= 128)
                routingIdentities.delete(routingIdentities.keys().next().value!);
              routingIdentities.set(key, { at: now, value });
              return { ...credential, ...value };
            }),
          ),
        (lock) =>
          Effect.sync(() => {
            lock.users--;
            if (lock.users === 0) identityLocks.delete(key);
          }),
      );
    },
  );
  const withVerifiedCredential: PullRequestService["withVerifiedCredential"] = (input, use) =>
    captureVerifiedCredential(input).pipe(
      Effect.flatMap(({ host, token, accountId, viewer, credentialFingerprint }) =>
        use({ accountId, viewer, credentialFingerprint }).pipe(
          Effect.provideService(SourceControlRateLimit.CredentialScope, credentialFingerprint),
          Effect.provideService(GitHubRequestPolicy.PinnedGitHubCredential, {
            host,
            token,
            credentialFingerprint,
          }),
        ),
      ),
    );
  const getRoutingIdentity: PullRequestService["getRoutingIdentity"] = (input) =>
    captureVerifiedCredential(input).pipe(
      Effect.map(({ accountId, viewer }) => ({ accountId, viewer })),
    );

  return {
    withVerifiedCredential,
    getRoutingIdentity,
    getViewerLogin: Effect.fn("GitHubPullRequestApi.getViewerLogin")(function (input) {
      return getRoutingIdentity(input).pipe(Effect.map((identity) => identity.viewer));
    }),
  } satisfies Partial<PullRequestService>;
}

/** @public */
export const make = Effect.gen(function* () {
  const transport = yield* makeTransport;
  const detail = makeDetail(transport);
  const workflows = makeWorkflows(transport);
  return GitHubPullRequestApi.of({
    ...makeRouting(transport),
    revalidateChecks: transport.revalidateChecks,
    pullRequestEvents: yield* GitHubPullRequestEvents.make,
    ...detail,
    ...workflows,
    ...makeActions({ ...transport, ...detail, ...workflows }),
    ...makeListing(transport),
    ...makeSearch(transport),
    ...makeStatistics(transport),
    ...makeSummaries(transport),
    ...makeActivity(transport),
    ...makeStacks(transport),
    ...makeCheckLogs(transport),
    ...makeCheckReruns(transport),
    ...makeFileContents(transport),
    ...makeDiff(transport),
    ...makeFileState(transport),
    ...makeThreadPage(transport),
    ...makeThreads(transport),
    ...makeReviewSubmission(transport),
    ...makeEdits(transport),
    ...makeReviewers(transport),
    ...makeLabels(transport),
    ...makeReferences(transport),
  });
});

export const layer = Layer.effect(GitHubPullRequestApi, make);

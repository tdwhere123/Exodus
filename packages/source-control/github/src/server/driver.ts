import {
  SourceControlSignInError,
  type SourceControlProviderKind,
} from "@exodus/contracts/workspace";
import {
  defineSourceControlDriver,
  withOwnServices,
  type SourceControlSignIn,
} from "@exodus/source-control-core/server/driver";
import { CredentialScope } from "@exodus/source-control-core/server/SourceControlRateLimit";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { HttpClient } from "effect/http";

import { definition } from "../shared/definition.ts";

import * as GitHubAppAccess from "./api/GitHubAppAccess.ts";
import * as GitHubAppSignIn from "./auth/GitHubAppSignIn.ts";
import * as GitHubCredentials from "./auth/GitHubCredentials.ts";
import { PinnedGitHubCredential } from "./api/GitHubRequestPolicy.ts";
import * as GitHubMediaFetch from "./api/gitHubMediaFetch.ts";
import * as GitHubPullRequestApi from "./pull-request/GitHubPullRequestApi.ts";
import * as GitHubPullRequestProvider from "./pull-request/GitHubPullRequestProvider.ts";
import * as GitHubRest from "./api/GitHubRest.ts";
import * as GitHubHttpClient from "./api/GitHubHttpClient.ts";
import * as GitHubIssueTracker from "./issue/GitHubIssueTracker.ts";
import * as GitHubSourceControlProvider from "./forge/GitHubSourceControlProvider.ts";

// `GitHubRest.layerWithDependencies` carries the quota reserve every GitHub reader shares, so it
// must be built once; the driver is.
const services = GitHubPullRequestApi.layer.pipe(
  Layer.provideMerge(GitHubAppAccess.layer),
  Layer.provideMerge(GitHubRest.layerWithDependencies),
  Layer.provideMerge(GitHubHttpClient.layer),
);

const makeSignIn = Effect.gen(function* () {
  const appSignIn = yield* GitHubAppSignIn.GitHubAppSignIn;
  const appAccess = yield* GitHubAppAccess.GitHubAppAccess;
  const kind: SourceControlProviderKind = definition.kind;
  return {
    start: appSignIn.start,
    wait: (host) =>
      appSignIn.wait(host).pipe(
        Effect.andThen(
          appAccess.viewer(host).pipe(
            Effect.mapError(
              (cause) =>
                new SourceControlSignInError({
                  provider: kind,
                  host,
                  reason: "failed",
                  detail: "Signed in, but GitHub would not say which account it belongs to.",
                  cause,
                }),
            ),
          ),
        ),
        Effect.map((account) => ({ account })),
      ),
    cancel: appSignIn.cancel,
    access: appAccess.reach,
  } satisfies SourceControlSignIn;
});

const starredPath = (repository: string) => {
  const segments = repository.split("/");
  // "." and ".." survive encoding and would normalize the URL out of user/starred.
  return segments.length === 2 && segments.every((segment) => !["", ".", ".."].includes(segment))
    ? `user/starred/${segments.map(encodeURIComponent).join("/")}`
    : undefined;
};

// Only 204 means starred. Tokens without star access, a missing login, and 404 all read as false.
export const makeIsRepositoryStarred = Effect.gen(function* () {
  const api = yield* GitHubRest.GitHubRest;
  return Effect.fn("GitHubDriver.isRepositoryStarred")(
    function* (host: string, repository: string) {
      const path = starredPath(repository);
      if (path === undefined) return false;
      const response = yield* api.rest({
        host,
        operation: "isRepositoryStarred",
        path,
        allowReserve: false,
      });
      return response.status === 204;
    },
    Effect.orElseSucceed(() => false),
  );
});

// False on any failure, such as a token or app sign-in without permission to star.
export const makeStarRepository = Effect.gen(function* () {
  const api = yield* GitHubRest.GitHubRest;
  return Effect.fn("GitHubDriver.starRepository")(
    function* (host: string, repository: string) {
      const path = starredPath(repository);
      if (path === undefined) return false;
      const response = yield* api.rest({ host, operation: "starRepository", method: "PUT", path });
      return response.status === 204;
    },
    Effect.orElseSucceed(() => false),
  );
});

const makeObservationCredential = Effect.gen(function* () {
  const credentials = yield* GitHubCredentials.GitHubCredentials;
  const appSignIn = yield* GitHubAppSignIn.GitHubAppSignIn;
  const localCredential = Effect.fn("GitHubDriver.localObservationCredential")(function* (
    host: string,
  ) {
    const saved = yield* credentials.saved(host);
    if (Option.isSome(saved)) return saved.value;
    const app = yield* appSignIn.localToken(host);
    if (Option.isSome(app)) {
      return {
        host,
        token: Redacted.make(app.value),
        source: "app" as const,
        fingerprint: yield* credentials.fingerprint(host, app.value),
      };
    }
    yield* credentials.invalidate(host);
    return yield* credentials.get(host);
  });
  return Effect.fn("GitHubDriver.observationCredential")(function* (rawHost: string) {
    const host = rawHost.trim().toLowerCase();
    const credential = yield* localCredential(host).pipe(Effect.orElseSucceed(() => null));
    if (credential === null) return null;
    return {
      fingerprint: credential.fingerprint,
      use: <A, E, R>(operation: Effect.Effect<A, E, R>) =>
        operation.pipe(
          Effect.provideService(CredentialScope, credential.fingerprint),
          Effect.provideService(PinnedGitHubCredential, {
            host: credential.host,
            token: credential.token,
            credentialFingerprint: credential.fingerprint,
            source: credential.source,
          }),
        ),
    };
  });
});

const makeInstance = Effect.gen(function* () {
  const mediaHttpClient = yield* HttpClient.HttpClient;
  return yield* withOwnServices(
    Effect.all({
      sourceControl: GitHubSourceControlProvider.make,
      discovery: GitHubSourceControlProvider.makeDiscovery,
      pullRequests: GitHubPullRequestProvider.make,
      issues: GitHubIssueTracker.make,
      observationCredential: makeObservationCredential,
      fetchMedia: GitHubMediaFetch.make.pipe(
        Effect.provideService(HttpClient.HttpClient, mediaHttpClient),
      ),
      signIn: makeSignIn,
      isRepositoryStarred: makeIsRepositoryStarred,
      starRepository: makeStarRepository,
    }),
    services,
  );
});

export const driver = defineSourceControlDriver({
  kind: definition.kind,
  definition,
  make: makeInstance,
});

import {
  PullRequestOperationError,
  PullRequestUnavailableError,
  type PullRequestPreview,
  type PullRequestState,
} from "@exodus/contracts/workspace";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { PullRequestProviderError } from "@exodus/source-control-core/server/PullRequestProvider";
import type { PullRequestError, UnavailableRequirementOf } from "../pullRequestTypes.ts";

export const DEFAULT_REPOSITORY_LIST_LIMIT = 99;
export const REPOSITORY_CONCURRENCY = 12;
export const DETAIL_CACHE_CAPACITY = 128;
export const LIST_CACHE_TTL = Duration.seconds(30);
export const DETAIL_CACHE_TTL = Duration.seconds(60);
export const MERGED_DETAIL_CACHE_TTL = Duration.minutes(10);
export const CHECKS_CACHE_TTL = Duration.seconds(15);
export const STALE_DETAIL_WINDOW = Duration.minutes(10);

export const detailTimeToLive = (state: PullRequestState | undefined) =>
  state === "merged" ? MERGED_DETAIL_CACHE_TTL : DETAIL_CACHE_TTL;

export const isPullRequestProviderError = Schema.is(PullRequestProviderError);

export const isProviderUnusable = (error: PullRequestProviderError): boolean =>
  error.reason === "missing-tool" || error.reason === "unauthenticated";

export const unavailableRequirement = (
  requirementOf: UnavailableRequirementOf,
  error: PullRequestProviderError,
): string | undefined => {
  const requirement = requirementOf(error.provider);
  if (requirement === undefined) return undefined;
  return error.reason === "missing-tool" ? requirement.missing : requirement.unauthenticated;
};

export const providerDetail = (
  requirementOf: UnavailableRequirementOf,
  error: PullRequestProviderError,
): string => {
  if (!isProviderUnusable(error)) return error.detail;
  return unavailableRequirement(requirementOf, error) ?? error.detail;
};

export const toPullRequestErrorWith =
  (requirementOf: UnavailableRequirementOf) =>
  (operation: string) =>
  (error: PullRequestProviderError): PullRequestError => {
    if (isProviderUnusable(error)) {
      const requirement = unavailableRequirement(requirementOf, error);
      return new PullRequestUnavailableError({
        reason: error.reason === "missing-tool" ? "cli-missing" : "cli-unauthenticated",
        provider: error.provider,
        ...(requirement === undefined ? {} : { requirement }),
        cause: error,
      });
    }
    return new PullRequestOperationError({
      operation,
      detail: error.detail,
      ...(error.reason === "not-found" ? { reason: "not-found" as const } : {}),
      cause: error,
    });
  };

export const observeRead = Effect.fnUntraced(function* <A, E, R>(read: Effect.Effect<A, E, R>) {
  const observedAt = yield* Clock.currentTimeMillis;
  return { value: yield* read, observedAt };
});

export const isHeadSha = (head: string, expected: string) => {
  const wanted = expected.toLowerCase();
  return /^[0-9a-f]{7,}$/.test(wanted) ? head.toLowerCase().startsWith(wanted) : head === expected;
};

export const previewFields = (value: PullRequestPreview): PullRequestPreview => ({
  projectId: value.projectId,
  repository: value.repository,
  number: value.number,
  title: value.title,
  url: value.url,
  author: value.author,
  state: value.state,
  isDraft: value.isDraft,
  createdAt: value.createdAt,
});

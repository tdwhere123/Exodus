/**
 * Pure repository locator, remote parsing, clone URL selection, checkout branch naming,
 * credential resolution, and Bitbucket Cloud query-filter helpers.
 */
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  requireSettingsSecretLiteral,
  type ServerSettings,
  SettingsSecretUnresolvedError,
} from "@exodus/contracts/host";
import { TrimmedNonEmptyString } from "@exodus/contracts/protocol/identity";
import type {
  SourceControlProviderAuth,
  SourceControlRepositoryCloneUrls,
} from "@exodus/contracts/workspace";
import { sanitizeBranchFragment } from "@exodus/shared/git";
import { isSshRemoteUrl } from "@exodus/shared/sourceControl";
import * as SourceControlProvider from "@exodus/source-control-core/server/SourceControlProvider";

import type * as BitbucketClient from "../shared/definition.ts";
import type { BitbucketPullRequestSchema } from "./bitbucketPullRequests.ts";
import * as DateTime from "effect/DateTime";
import type {
  PullRequestListState,
  PullRequestMergeMethod,
  PullRequestReviewPosition,
} from "@exodus/contracts/workspace";

const DEFAULT_API_BASE_URL = "https://api.bitbucket.org/2.0";

export const BitbucketApiEnvConfig = Config.all({
  baseUrl: Config.String("EXODUS_BITBUCKET_API_BASE_URL").pipe(
    Config.withDefault(DEFAULT_API_BASE_URL),
  ),
  accessToken: Config.String("EXODUS_BITBUCKET_ACCESS_TOKEN").pipe(Config.option),
  email: Config.String("EXODUS_BITBUCKET_EMAIL").pipe(Config.option),
  apiToken: Config.String("EXODUS_BITBUCKET_API_TOKEN").pipe(Config.option),
});

export const RawBitbucketRepositorySchema = Schema.Struct({
  full_name: TrimmedNonEmptyString,
  links: Schema.Struct({
    html: Schema.optional(Schema.Struct({ href: TrimmedNonEmptyString })),
    clone: Schema.optional(
      Schema.Array(
        Schema.Struct({
          name: TrimmedNonEmptyString,
          href: TrimmedNonEmptyString,
        }),
      ),
    ),
  }),
  mainbranch: Schema.optional(Schema.NullOr(Schema.Struct({ name: TrimmedNonEmptyString }))),
});

export const RawBitbucketBranchingModelSchema = Schema.Struct({
  development: Schema.optional(
    Schema.Struct({
      branch: Schema.optional(
        Schema.NullOr(Schema.Struct({ name: Schema.optional(TrimmedNonEmptyString) })),
      ),
      is_valid: Schema.optional(Schema.Boolean),
      name: Schema.optional(Schema.NullOr(Schema.String)),
      use_mainbranch: Schema.optional(Schema.Boolean),
    }),
  ),
});

export const BitbucketUserSchema = Schema.Struct({
  username: Schema.optional(TrimmedNonEmptyString),
  display_name: Schema.optional(TrimmedNonEmptyString),
  account_id: Schema.optional(TrimmedNonEmptyString),
});

export interface BitbucketRepositoryLocator {
  readonly workspace: string;
  readonly repoSlug: string;
}

export type BitbucketCredential =
  | { readonly kind: "access-token"; readonly accessToken: string }
  | { readonly kind: "api-token"; readonly email: string; readonly apiToken: string };

/** Invalid header values can throw errors containing credentials; treat them as unset. */
const HEADER_SAFE = /^[\x21-\x7e]+$/u;

export function nonEmpty(value: string | undefined): Option.Option<string> {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed.length === 0 ? Option.none() : Option.some(trimmed);
}

export function originOf(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

export function normalizeChangeRequestId(reference: string): string {
  const trimmed = reference.trim().replace(/^#/, "");
  const urlMatch = /(?:pull-requests|pullrequests|pull-request|pull|pr)\/(\d+)(?:\D.*)?$/i.exec(
    trimmed,
  );
  return urlMatch?.[1] ?? trimmed;
}

export function sourceWorkspace(input: {
  readonly headSelector: string;
  readonly source?: SourceControlProvider.SourceControlRefSelector;
}): string | undefined {
  if (input.source?.owner) return input.source.owner;
  return SourceControlProvider.parseSourceControlOwnerRef(input.headSelector)?.owner;
}

export function toBitbucketStates(
  state: "open" | "closed" | "merged" | "all",
): ReadonlyArray<string> {
  switch (state) {
    case "open":
      return ["OPEN"];
    case "closed":
      return ["DECLINED", "SUPERSEDED"];
    case "merged":
      return ["MERGED"];
    case "all":
      return ["OPEN", "MERGED", "DECLINED", "SUPERSEDED"];
  }
}

export function bitbucketQueryString(filters: ReadonlyArray<string>): string {
  return filters.join(" AND ");
}

export function bitbucketStateFilter(states: ReadonlyArray<string>): string {
  return states.length === 1
    ? `state = "${states[0]}"`
    : `(${states.map((state) => `state = "${state}"`).join(" OR ")})`;
}

export function parseBitbucketRepositorySlug(value: string): BitbucketRepositoryLocator | null {
  const normalized = value.trim().replace(/\.git$/u, "");
  const parts = normalized.split("/").filter((part) => part.length > 0);
  if (parts.length < 2) return null;
  const workspace = parts.at(-2);
  const repoSlug = parts.at(-1);
  return workspace && repoSlug ? { workspace, repoSlug } : null;
}

export function parseBitbucketRemoteUrl(remoteUrl: string): BitbucketRepositoryLocator | null {
  const trimmed = remoteUrl.trim();
  const scpMatch = /^[a-zA-Z0-9._-]+@[^:/]+:(.+)$/.exec(trimmed);
  if (scpMatch?.[1]) {
    return parseBitbucketRepositorySlug(scpMatch[1]);
  }
  try {
    return parseBitbucketRepositorySlug(new URL(trimmed).pathname);
  } catch {
    return null;
  }
}

export function normalizeRepositoryCloneUrls(
  raw: typeof RawBitbucketRepositorySchema.Type,
): SourceControlRepositoryCloneUrls {
  const httpClone =
    raw.links.clone?.find((entry) => entry.name.toLowerCase() === "https")?.href ??
    raw.links.html?.href;
  const sshClone = raw.links.clone?.find((entry) => entry.name.toLowerCase() === "ssh")?.href;
  return {
    nameWithOwner: raw.full_name,
    url: httpClone ?? raw.links.html?.href ?? raw.full_name,
    sshUrl: sshClone ?? httpClone ?? raw.full_name,
  };
}

export function defaultChangeRequestTargetBranch(input: {
  readonly repository: typeof RawBitbucketRepositorySchema.Type;
  readonly branchingModel: typeof RawBitbucketBranchingModelSchema.Type | null;
}): string | null {
  const repositoryMainBranch = input.repository.mainbranch?.name ?? null;
  const development = input.branchingModel?.development;
  if (!development || development.use_mainbranch === true || development.is_valid === false) {
    return repositoryMainBranch;
  }
  const developmentBranch = development.branch?.name?.trim() ?? development.name?.trim() ?? "";
  if (developmentBranch.length === 0 || developmentBranch === "null") {
    return repositoryMainBranch;
  }
  return developmentBranch;
}

export function selectCloneUrl(input: {
  readonly cloneUrls: SourceControlRepositoryCloneUrls;
  readonly originRemoteUrl: string | null;
}): string {
  return input.originRemoteUrl && isSshRemoteUrl(input.originRemoteUrl)
    ? input.cloneUrls.sshUrl
    : input.cloneUrls.url;
}

export function checkoutBranchName(input: {
  readonly pullRequestId: number;
  readonly headBranch: string;
  readonly isCrossRepository: boolean;
}): string {
  return input.isCrossRepository
    ? `t3code/pr-${input.pullRequestId}/${sanitizeBranchFragment(input.headBranch)}`
    : input.headBranch;
}

export function repositoryNameWithOwner(
  repository: Schema.Schema.Type<typeof BitbucketPullRequestSchema>["source"]["repository"],
): string | null {
  const fullName = repository?.full_name?.trim() ?? "";
  return fullName.length > 0 ? fullName : null;
}

export function repositoryOwnerName(repositoryName: string): string {
  return repositoryName.split("/")[0]?.trim() || "bitbucket";
}

function credentialFrom(input: {
  readonly accessToken: string;
  readonly email: string;
  readonly apiToken: string;
}): BitbucketCredential | null {
  if (HEADER_SAFE.test(input.accessToken)) {
    return { kind: "access-token", accessToken: input.accessToken };
  }
  if (HEADER_SAFE.test(input.email) && HEADER_SAFE.test(input.apiToken)) {
    return { kind: "api-token", email: input.email, apiToken: input.apiToken };
  }
  return null;
}

export const resolveCredential = Effect.fn("BitbucketApi.resolveCredential")(function* (
  settings: BitbucketClient.BitbucketSettings,
  secretProviders: ServerSettings["secretProviders"],
  env: Config.Success<typeof BitbucketApiEnvConfig>,
): Effect.fn.Return<BitbucketCredential | null, SettingsSecretUnresolvedError> {
  const accessToken = yield* requireSettingsSecretLiteral(settings.accessToken, secretProviders);
  const apiToken = HEADER_SAFE.test(accessToken)
    ? ""
    : yield* requireSettingsSecretLiteral(settings.apiToken, secretProviders);
  return (
    credentialFrom({ accessToken, email: settings.email, apiToken }) ??
    credentialFrom({
      accessToken: Option.getOrElse(env.accessToken, () => ""),
      email: Option.getOrElse(env.email, () => ""),
      apiToken: Option.getOrElse(env.apiToken, () => ""),
    })
  );
});

export function authFromCredential(
  credential: BitbucketCredential | null,
): SourceControlProviderAuth {
  if (credential?.kind === "access-token") {
    return {
      status: "unknown",
      account: Option.none(),
      host: Option.some("bitbucket.org"),
      detail: Option.some("An access token is configured."),
    };
  }
  if (credential?.kind === "api-token") {
    return {
      status: "unknown",
      account: Option.some(credential.email),
      host: Option.some("bitbucket.org"),
      detail: Option.some("An API token is configured."),
    };
  }
  return {
    status: "unauthenticated",
    account: Option.none(),
    host: Option.some("bitbucket.org"),
    detail: Option.some(
      "Add a Bitbucket token in Settings → Source control & issues, or set the EXODUS_BITBUCKET_* environment variables on the server.",
    ),
  };
}

export function stateParams(state: PullRequestListState): ReadonlyArray<string> {
  switch (state) {
    case "open":
      return ["OPEN"];
    case "merged":
      return ["MERGED"];
    case "closed":
      return ["DECLINED", "SUPERSEDED"];
    case "all":
      return ["OPEN", "MERGED", "DECLINED", "SUPERSEDED"];
  }
}

/**
 * The backslash is escaped first, or escaping the quote would only produce a literal
 * backslash followed by a live quote.
 */
export function filterLiteral(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

export function searchFilter(query: string): string {
  const literal = filterLiteral(query);
  return `(title ~ "${literal}" OR description ~ "${literal}")`;
}

export function authorFilter(login: string): string {
  const literal = filterLiteral(login);
  return `(author.nickname = "${literal}" OR author.display_name = "${literal}")`;
}

// Bitbucket keeps microseconds; include the cursor's whole millisecond before excluding seen IDs.
export function updatedBeforeFilter(updatedBefore: string): string {
  return Option.match(DateTime.make(updatedBefore), {
    onNone: () => `updated_on <= ${updatedBefore}`,
    onSome: (instant) =>
      `updated_on < ${DateTime.formatIso(DateTime.add(instant, { milliseconds: 1 }))}`,
  });
}

export function mergeStrategy(method: PullRequestMergeMethod | undefined): string {
  switch (method) {
    case "squash":
      return "squash";
    case "rebase":
      return "rebase_fast_forward";
    default:
      return "merge_commit";
  }
}

export function bitbucketReviewPosition(
  position: PullRequestReviewPosition,
): { readonly from: number } | { readonly to: number } {
  switch (position.kind) {
    case "added":
      return { to: position.newLine };
    case "deleted":
      return { from: position.oldLine };
    case "context":
      return position.side === "left" ? { from: position.oldLine } : { to: position.newLine };
  }
}

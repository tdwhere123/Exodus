import {
  SourceControlProviderKind,
  type PullRequestAction,
  type PullRequestReviewVerdict,
  type SourceControlProviderInfo,
} from "@exodus/contracts/workspace";
import {
  secretSetting,
  SettingsSecretValue,
  type RepositoryIdentity,
} from "@exodus/contracts/host";
import { TrimmedNonEmptyString, TrimmedString } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

/**
 * The two strings are what `changeRequestHost` and the project's `repositoryIdentity` produce
 * from a git remote — lower case, no port, the full path below the host — because links are
 * matched against those. `authority` keeps the port for hosts whose identity includes it.
 */
export interface ChangeRequestLink {
  readonly host: string;
  readonly repository: string;
  readonly number: number;
  readonly authority?: string;
}

/**
 * An issue as a URL names it: the host it is served from, the container the tracker addresses
 * it by, and its native key there. Written like a project's own binding, lower case, because
 * links are matched against those.
 */
export interface IssueLink {
  readonly host: string;
  readonly scope: string;
  /** An equivalent binding scope when the provider allows another spelling in URLs. */
  readonly scopeAlias?: string;
  readonly key: string;
}

export interface ParsedChangeRequestUrl extends ChangeRequestLink {
  /** The repository's browser URL, without query or hash. */
  readonly repositoryUrl: string;
}

export interface CommitLink {
  readonly host: string;
  readonly repository: string;
  readonly sha: string;
  readonly authority?: string;
}

export interface CommitUrlInput extends Omit<ChangeRequestUrlInput, "number"> {
  readonly sha: string;
}

export interface ChangeRequestTerminology {
  readonly shortLabel: string;
  /** Spelled out because the article follows how the label is said: "an MR". */
  readonly shortLabelWithArticle: string;
  readonly singular: string;
  readonly plural: string;
}

export interface ChangeRequestUrlInput {
  readonly host: string;
  readonly repository: string;
  readonly number: number;
  readonly remoteUrl?: string | undefined;
  /** The repository's browser URL; when given, the result is this plus the host's route. */
  readonly webUrl?: string | undefined;
}

export type ChangeRequestProjectIdentity = Pick<
  RepositoryIdentity,
  "canonicalKey" | "locator" | "webUrl" | "displayName" | "owner" | "name"
>;

export type ChangeRequestHostIdentity =
  | {
      readonly canonicalKey?: string | undefined;
      readonly locator?: { readonly remoteUrl: string } | undefined;
      readonly webUrl?: string | undefined;
    }
  | null
  | undefined;

export type RepositorySelectorIdentity = Pick<
  RepositoryIdentity,
  "provider" | "displayName" | "owner" | "name"
>;

export type IssueScopeIdentity = RepositorySelectorIdentity &
  Partial<Pick<RepositoryIdentity, "canonicalKey">>;

/** A git-host tracker a project's issues are read from and filed in. */
export interface IssueBinding {
  readonly tracker: SourceControlProviderKind;
  readonly host: string;
  readonly scope: string;
}

/** A git remote's host, as `recognizeRemote` reads it. */
export interface GitRemoteHost {
  /** Trimmed. */
  readonly remoteUrl: string;
  /** Lower case. Keeps the port of an HTTP remote, never an SSH one. */
  readonly host: string;
  /** `host` without its port. */
  readonly hostname: string;
}

export interface ChangeRequestCheckoutInput {
  readonly number: number;
  readonly headBranch: string;
  readonly headRepositoryNameWithOwner?: string | null | undefined;
  readonly repositoryUrl?: string | null | undefined;
}

/** Media a host serves only to a request carrying a credential, as `mediaUrl` reads it. */
export interface SourceControlMediaUrl {
  /** The canonical URL to fetch, the same for every spelling of one file. */
  readonly fetchUrl: string;
  /** A file name for the media, safe to put in a path or a download. */
  readonly fileName: string;
  /** Set when the URL alone says what the media is, as an extensionless upload can. */
  readonly kind?: "image" | "video";
  /** Set when the bytes behind `fetchUrl` can never change, so a client may cache them by it. */
  readonly immutable?: true;
}

export interface ReferenceAutolink {
  /** Where `text` starts in the string that was searched. */
  readonly index: number;
  readonly text: string;
  /** What to show for the link, which can be shorter than `text`, as for a commit SHA. */
  readonly label: string;
  readonly url: string;
  readonly kind: "reference" | "commit" | "mention";
}

/**
 * A host's mark as data, so web and mobile draw the same artwork without React in the host's
 * package. Paths only: a circle or rectangle is written as a path.
 */
export interface SourceControlIcon {
  readonly viewBox: string;
  /** Always in user space, as `gradientUnits="userSpaceOnUse"`. */
  readonly gradients?: ReadonlyArray<SourceControlIconGradient>;
  readonly paths: ReadonlyArray<SourceControlIconPath>;
}

export interface SourceControlIconGradient {
  /** Unique within the icon; renderers make it unique on the page. */
  readonly id: string;
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly transform?: string;
  readonly stops: ReadonlyArray<{
    readonly offset: number;
    readonly color: string;
    readonly opacity?: number;
  }>;
}

/** A colour, `currentColor` for a mark drawn in the text colour, or one of the icon's gradients. */
export type SourceControlIconPaint = string | { readonly gradient: string };

export interface SourceControlIconPath {
  readonly d: string;
  /** Absent means unfilled. */
  readonly fill?: SourceControlIconPaint;
  readonly fillRule?: "evenodd" | "nonzero";
  readonly fillOpacity?: number;
  readonly stroke?: string;
  readonly strokeWidth?: number;
}

/** Whether the mark is drawn in the text colour alone, so a client may tint it. */
export function isMonochromeSourceControlIcon(icon: SourceControlIcon): boolean {
  return icon.paths.every(
    (path) =>
      (path.fill === undefined || path.fill === "currentColor") &&
      (path.stroke === undefined || path.stroke === "currentColor"),
  );
}

/**
 * For a host whose server signs in per hostname, with a saved token or one of a CLI's logins.
 * Its `settings` include `hostCredentialSettingsFields`, and clients show controls for those
 * instead of the generic settings form.
 */
export interface SourceControlHostCredentials {
  /** The command name, as `gh`. */
  readonly cliName: string;
  /** The CLI's product name, as `GitHub CLI`. */
  readonly cliLabel: string;
  readonly loginCommand: string;
  /** The variable the server reads a token from, which a saved token takes precedence over. */
  readonly tokenEnvVar: string;
  /** What a token must be granted, completing "Give it …". */
  readonly tokenAccess: string;
  readonly newTokenUrl: (host: string) => string;
  /** Signing in through the forge's own app instead of a token or CLI login. */
  readonly appSignIn?: SourceControlAppSignIn;
}

/**
 * A forge app the server signs in to with a device code, on the hosts it is registered on. The
 * session it keeps is the `signIns` setting, which takes precedence over everything but a saved
 * token.
 */
export interface SourceControlAppSignIn {
  /** The app's name on the forge, as the consent screen shows it. */
  readonly appName: string;
  readonly hosts: ReadonlyArray<string>;
  /** Where an account or organization installs the app so it can reach its repositories. */
  readonly installUrl: string;
  /** Where the user revokes the app's access entirely. */
  readonly revokeUrl: string;
}

export const SourceControlHostName = TrimmedNonEmptyString.pipe(
  Schema.decodeTo(Schema.String, SchemaTransformation.toLowerCase()),
);

export const HostAccountChoice = Schema.Struct({
  account: Schema.optionalKey(TrimmedNonEmptyString),
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
});

export type HostAccountChoice = typeof HostAccountChoice.Type;

/** Per-hostname settings of a host with `credentials`, keyed by lower-case hostname. */
export const hostCredentialSettingsFields = {
  hosts: Schema.Record(SourceControlHostName, HostAccountChoice).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
    Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
  ),
  tokens: Schema.Record(SourceControlHostName, SettingsSecretValue).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
    secretSetting,
    Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
  ),
  /** The serialized session of an `appSignIn`, owned by the server's driver. */
  signIns: Schema.Record(SourceControlHostName, TrimmedString).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
    secretSetting,
    Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
  ),
};

export const HostCredentialSettings = Schema.Struct(hostCredentialSettingsFields);
export type HostCredentialSettings = typeof HostCredentialSettings.Type;

/**
 * What the server and every client know about a forge. It is plain data and pure functions so
 * one copy serves both sides; a lint rule keeps UI runtimes out of `shared/`.
 */
export interface SourceControlDefinition {
  readonly kind: SourceControlProviderKind;
  readonly label: string;
  readonly pickerLabel: string;
  /** Null for a host without a mark of its own; clients draw a generic change request glyph. */
  readonly icon: SourceControlIcon | null;
  /** Further words settings search finds this host by, besides its label. */
  readonly searchKeywords?: ReadonlyArray<string>;
  readonly credentials?: SourceControlHostCredentials;
  readonly changeRequest: ChangeRequestTerminology;
  readonly repositoryPathHint: string;
  readonly publicHost: string | null;
  readonly publishDescription: string;
  readonly publishHost: (signedInHost: string | null) => string;
  readonly newRepositoryOwner: (account: string | null) => { readonly owner: string | null } | null;
  readonly defaultCloneTransport: "https" | "ssh";
  readonly changeRequestUrl: (input: ChangeRequestUrlInput) => string | null;
  readonly commitUrl?: (input: CommitUrlInput) => string | null;
  /** `known` is set when the caller already knows this host serves the URL's repository. */
  readonly parseCommitUrl?: (url: URL, known: boolean) => CommitLink | null;
  /** Null when the URL is not one of this host's change requests. */
  readonly parseChangeRequestUrl: (url: URL) => ParsedChangeRequestUrl | null;
  /**
   * Null when the URL is not one of this host's issues. Absent for a host with none. `known` is
   * set when the caller already knows this host serves the URL's repository.
   */
  readonly parseIssueUrl?: (url: URL, known: boolean) => IssueLink | null;
  /**
   * The repository URL when `url` is a page inside one of this host's repositories. `known` is set
   * when the caller already knows this host serves the URL's repository. Off a known host, return
   * `url.href` when the path may already be a clone URL, so no rewrite happens.
   */
  readonly repositoryUrlFromPage?: (url: URL, known: boolean) => string | null;
  /**
   * The change request URL a `reference` autolink might name, such as a GitHub `#123` written
   * through the issue route. Only a candidate: the caller must read it as a change request
   * before treating it as one.
   */
  readonly changeRequestUrlFromReferenceAutolink: (url: URL) => string | null;
  /**
   * The actions this host can take on a change request, the same list its server provider
   * declares in `capabilities.actions`.
   */
  readonly changeRequestActions: ReadonlySet<PullRequestAction>;
  readonly checkoutCommand: (changeRequest: ChangeRequestCheckoutInput) => string | null;
  /**
   * Matches a shell command that merges or closes a change request with this host's CLI, which
   * sends T3 no notification of its own. Absent for a host with no such CLI.
   */
  readonly changeRequestCloseCommand?: RegExp;
  /**
   * Matches a shell command that opens a change request with this host's CLI and prints its URL
   * on a line of its own. Absent for a host with no such CLI.
   */
  readonly changeRequestCreateCommand?: RegExp;
  readonly authorProfileUrl: (login: string, repositoryUrl: string) => string | null;
  /**
   * The references this host's own renderer links in plain text, such as `#12` or a commit SHA,
   * resolved against `repositoryUrl`, in the order they appear. Absent for a host whose grammar
   * T3 does not apply.
   */
  readonly referenceAutolinks?: (
    text: string,
    repositoryUrl: string,
  ) => ReadonlyArray<ReferenceAutolink>;
  /** True when the host renders a single newline in change request text as a line break. */
  readonly hardLineBreaks?: boolean;
  /** Where the host lists a change request's checks. Absent means the change request's own page. */
  readonly changeRequestChecksUrl?: (changeRequestUrl: string) => string;
  /**
   * The actions a server too old to report `capabilities.actions` could still take on this host's
   * change requests. Absent means none.
   */
  readonly changeRequestActionsWhenUnreported?: ReadonlySet<PullRequestAction>;
  /**
   * `host` when the server lists change requests in many repositories on this host with one read,
   * so a page's size bounds the rows of every repository together. Absent means one read per
   * repository.
   */
  readonly changeRequestListScope?: "host" | "repository";
  readonly reviewSummaryRequired: (verdict: PullRequestReviewVerdict) => boolean;
  readonly checkoutCommandArgument: (input: string) => string | null;
  readonly isChangeRequestReference: (url: string) => boolean;
  readonly isChangeRequestInRepository: (
    identity: ChangeRequestProjectIdentity,
    link: ChangeRequestLink | CommitLink,
  ) => boolean;
  readonly canReadChangeRequestOnHost: (
    identity: ChangeRequestProjectIdentity,
    link: ChangeRequestLink,
  ) => boolean;
  readonly checkoutChangeRequestHost: (identity: ChangeRequestProjectIdentity) => string | null;
  /**
   * The ref the target repository publishes change request `number`'s head under, which names the
   * head even when it lives in a fork. Absent for a host that publishes none.
   */
  readonly changeRequestHeadRef?: (number: number) => string;
  /** Null when this host does not claim the remote. Asked in the registry's recognition order. */
  readonly recognizeRemote: (remote: GitRemoteHost) => SourceControlProviderInfo | null;
  /** The host change requests in the project are listed and keyed under. */
  readonly changeRequestHost?: (identity: ChangeRequestHostIdentity) => string;
  /**
   * What the host's tools take to select the project's repository. Absent means the repository
   * path, `owner/name`.
   */
  readonly repositorySelector?: (identity: RepositorySelectorIdentity) => string | null;
  /**
   * The container the project's issues live in, where that is not its repository: Azure DevOps
   * keeps work items per project. Null when the repository cannot be placed.
   */
  readonly issueScope?: (identity: IssueScopeIdentity) => string | null;
  /**
   * The key of a remote's lower case `host/path`, `.git` suffix kept, for a host that spells it
   * apart from `normalizeGitRemoteUrl`: over SSH and the web, or with `.git` as part of the name.
   * Null when the key is not this host's. Persisted keys are built with it: output must not change.
   */
  readonly repositoryKeyFromRemote?: (key: string) => string | null;
  /**
   * For a host with more than one spelling of a repository key: the one every spelling compares
   * equal under. Null when the key is not this host's.
   */
  readonly canonicalRepositoryKey?: (key: string) => string | null;
  /**
   * Null when `url` is not media this host keeps behind a credential. A client cannot load such
   * media itself, so it asks the server, whose driver for this host fetches it.
   */
  readonly mediaUrl?: (url: URL) => SourceControlMediaUrl | null;
  /**
   * A URL `mediaUrl` claims for the bytes of `path` at full commit `sha` in the repository at
   * `repositoryUrl`. Null or absent when the host cannot serve one.
   */
  readonly rawFileUrl?: (input: {
    readonly repositoryUrl: string;
    readonly sha: string;
    readonly path: string;
  }) => string | null;
  readonly settings?: SourceControlHostSettingsSchema;
}

export type SourceControlHostSettingsSchema = {
  readonly fields: Readonly<Record<string, Schema.Top>>;
} & Schema.Decoder<object>;

export function readSourceControlHostSettings<S extends SourceControlHostSettingsSchema>(
  schema: S,
  saved: unknown,
): S["Type"] {
  const decode = Schema.decodeUnknownOption(schema as Schema.Decoder<S["Type"]>);
  const decoded = decode(saved ?? {});
  if (decoded._tag === "Some") return decoded.value;
  const fallback = decode({});
  if (fallback._tag === "Some") return fallback.value;
  throw new Error("A source control host settings schema must decode an empty object.");
}

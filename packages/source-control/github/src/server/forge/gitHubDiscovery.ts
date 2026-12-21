import { requireSettingsSecretLiteral } from "@exodus/contracts/host";
import {
  SourceControlProviderKind,
  type SourceControlProviderDiscoveryItem,
} from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as HostProcess from "@exodus/shared/HostProcess";
import { GH_PROCESS_CONCURRENCY } from "../auth/GitHubCredentials.ts";
import * as GitHubAppSignIn from "../auth/GitHubAppSignIn.ts";
import * as GitHubRest from "../api/GitHubRest.ts";
import { gitHubApiHostForRemote } from "./gitHubRepositoryResolution.ts";
import {
  effectiveGitHubAccount,
  findAuthenticatedGitHubAccount,
  parseGitHubAuthStatus,
  type GitHubAuthStatusAccount,
} from "../auth/gitHubAuthStatus.ts";
import {
  combinedAuthOutput,
  firstSafeAuthLine,
  probeSourceControlProvider,
  providerAuth,
  type SourceControlAuthProbeInput,
  type SourceControlCliDiscoverySpec,
  type SourceControlManagedCliDiscoverySpec,
} from "@exodus/source-control-core/server/discovery";
import * as SourceControlHost from "@exodus/source-control-core/server/SourceControlHost";
import { readSourceControlHostSettings } from "@exodus/source-control-core/shared/definition";
import * as GitHubClient from "../../shared/definition.ts";
import { makeGhProcess } from "../auth/gitHubCliProcess.ts";

function authAccounts(accounts: ReadonlyArray<GitHubAuthStatusAccount>) {
  return accounts.map((entry) => ({
    host: entry.host,
    account: entry.account,
    active: entry.active,
    authenticated: entry.authenticated,
    ...(entry.error === null ? {} : { error: entry.error }),
    ...(entry.environmentVariable === null
      ? {}
      : { environmentVariable: entry.environmentVariable }),
  }));
}

export function parseGitHubAuth(
  input: SourceControlAuthProbeInput,
  settings: GitHubClient.GitHubSettings = readSourceControlHostSettings(GitHubClient.settings, {}),
) {
  const output = combinedAuthOutput(input);
  const authStatus = parseGitHubAuthStatus(input.stdout);
  const hosts = [...new Set(authStatus.accounts.map((entry) => entry.host))];
  const fallback = findAuthenticatedGitHubAccount(authStatus.accounts);
  const orderedHosts = fallback
    ? [fallback.host, ...hosts.filter((host) => host !== fallback.host)]
    : hosts;
  const chosen = orderedHosts
    .map((host) => effectiveGitHubAccount(host, authStatus.accounts, settings))
    .find((entry) => entry !== undefined);
  const accounts = authStatus.parsed ? { accounts: authAccounts(authStatus.accounts) } : {};

  if (chosen) {
    return {
      ...providerAuth({
        status: "authenticated",
        account: chosen.account,
        host: chosen.host,
        detail:
          chosen.environmentVariable === null
            ? undefined
            : `Using ${chosen.environmentVariable} from the server environment; it overrides the account chosen in Settings.`,
      }),
      ...accounts,
    };
  }

  if (fallback) {
    return {
      ...providerAuth({
        status: "unauthenticated",
        host: fallback.host,
        detail:
          "Every GitHub host gh is signed in to is turned off in Settings → Source control & issues.",
      }),
      ...accounts,
    };
  }

  const failedAccount = authStatus.accounts.find((entry) => entry.active) ?? authStatus.accounts[0];
  if (authStatus.parsed) {
    return {
      ...providerAuth({
        status: "unauthenticated",
        host: failedAccount?.host,
        detail:
          failedAccount?.error ??
          "Run `gh auth login` to authenticate GitHub CLI with an active account.",
      }),
      ...accounts,
    };
  }

  // gh before 2.81.0 rejects --json with a nonzero exit that resembles a signed-out CLI.
  if (input.exitCode !== 0 && output.includes("unknown flag: --json")) {
    return providerAuth({
      status: "unknown",
      detail:
        "GitHub CLI is too old to report sign-in status. Update `gh` to 2.81.0 or newer (for example `brew upgrade gh`) and rescan.",
    });
  }

  if (input.exitCode !== 0) {
    return providerAuth({
      status: "unauthenticated",
      detail: firstSafeAuthLine(output) ?? "Run `gh auth login` to authenticate GitHub CLI.",
    });
  }

  return providerAuth({
    status: "unknown",
    detail: firstSafeAuthLine(output) ?? "GitHub CLI auth status could not be parsed.",
  });
}

export const discovery = {
  type: "cli",
  kind: SourceControlProviderKind.make("github"),
  label: "GitHub",
  executable: "gh",
  versionArgs: ["--version"],
  authArgs: ["auth", "status", "--json", "hosts"],
  parseAuth: parseGitHubAuth,
  installHint:
    "Install the GitHub command-line tool (`gh`) via https://cli.github.com/ or your package manager (for example `brew install gh`).",
} satisfies SourceControlCliDiscoverySpec;

const decodeViewer = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ login: Schema.String })),
);

function environmentTokenVariable(environment: NodeJS.ProcessEnv): string | null {
  return ["GH_TOKEN", "GITHUB_TOKEN"].find((name) => environment[name]?.trim()) ?? null;
}

// `gh auth status` may not know environment tokens; check the API.
function remoteDiscovery(api: GitHubRest.GitHubRest["Service"]) {
  return {
    // Claim disabled hosts so errors identify the setting.
    refineUnknownRemote: ({ context }) => {
      const url = URL.parse(context.provider.baseUrl);
      if (!url?.host) return Effect.succeed(null);
      const host = gitHubApiHostForRemote(context.remoteUrl) ?? url.host;
      // A timeout or keyring failure propagates: the registry does not keep that answer.
      return api.credential(host).pipe(
        Effect.as(true),
        Effect.catchTags({
          GitHubCliMissingError: () => Effect.succeed(false),
          GitHubHostDisabledError: () => Effect.succeed(true),
          GitHubNotSignedInError: () => Effect.succeed(false),
        }),
        Effect.map((known) =>
          known
            ? ({
                kind: SourceControlProviderKind.make("github"),
                name: host === "github.com" ? "GitHub" : "GitHub Self-Hosted",
                baseUrl: host === url.host ? context.provider.baseUrl : `https://${host}`,
              } as const)
            : null,
        ),
      );
    },
  } satisfies Pick<SourceControlManagedCliDiscoverySpec, "refineUnknownRemote">;
}

export const makeDiscovery = Effect.gen(function* () {
  const api = yield* GitHubRest.GitHubRest;
  const sourceControlHost = yield* SourceControlHost.SourceControlHost;
  const process = yield* makeGhProcess;
  const environment = yield* HostProcess.Environment;
  const appSignIn = yield* GitHubAppSignIn.GitHubAppSignIn;
  const offerAppSignIn = <A extends SourceControlProviderDiscoveryItem>(item: A): A =>
    appSignIn.enabled ? { ...item, appSignIn: true } : item;

  return {
    type: "managed-cli",
    kind: discovery.kind,
    label: discovery.label,
    installHint: discovery.installHint,
    probe: Effect.fn("GitHubSourceControlProvider.discovery")(function* (cwd: string) {
      const current = yield* sourceControlHost.settings
        .getWithSecrets(GitHubClient.definition.kind)
        .pipe(Effect.orElseSucceed(() => undefined));
      const settings = readSourceControlHostSettings(
        GitHubClient.settings,
        current?.sourceControlHosts[GitHubClient.definition.kind],
      );
      const cli = yield* probeSourceControlProvider({
        cwd,
        process: {
          run: (input) => process.run({ ...input, concurrency: GH_PROCESS_CONCURRENCY }),
        },
        spec: { ...discovery, parseAuth: (input) => parseGitHubAuth(input, settings) },
      });
      const saved = yield* Effect.result(
        requireSettingsSecretLiteral(settings.tokens["github.com"], current?.secretProviders ?? {}),
      );
      if (Result.isFailure(saved) && settings.hosts["github.com"]?.enabled !== false) {
        return offerAppSignIn({
          ...cli,
          status: "available" as const,
          auth: providerAuth({
            status: "unauthenticated",
            host: "github.com",
            detail: saved.failure.message,
          }),
        });
      }
      const savedToken = Result.isSuccess(saved) && saved.success.trim() !== "";
      const signedIn =
        appSignIn.enabled && !savedToken && (settings.signIns["github.com"] ?? "").trim() !== "";
      const variable = environmentTokenVariable(environment);
      const appName = GitHubClient.APP_SIGN_IN.appName;
      const tokenSource = savedToken
        ? "the token saved in Settings"
        : signedIn
          ? `the ${appName} sign-in`
          : variable;
      if (tokenSource === null || settings.hosts["github.com"]?.enabled === false) {
        return offerAppSignIn(cli);
      }
      const viewer = yield* api
        .rest({ host: "github.com", operation: "discovery", path: "user" })
        .pipe(Effect.result);
      const login = Result.isSuccess(viewer)
        ? Option.getOrUndefined(decodeViewer(viewer.success.body))?.login
        : undefined;
      const accounts = cli.auth.accounts === undefined ? {} : { accounts: cli.auth.accounts };
      return offerAppSignIn({
        ...cli,
        status: "available" as const,
        auth: {
          ...(login !== undefined
            ? providerAuth({
                status: "authenticated",
                account: login,
                host: "github.com",
                detail: savedToken
                  ? "Using the token saved in Settings; it overrides GH_TOKEN and the gh login."
                  : signedIn
                    ? `Signed in with ${appName}.`
                    : `Using ${variable} from the server environment; it overrides the account chosen in Settings.`,
              })
            : Result.isFailure(viewer) && viewer.failure._tag !== "GitHubApiAuthenticationError"
              ? providerAuth({
                  status: "unknown",
                  host: "github.com",
                  detail: `Could not check ${savedToken || signedIn ? tokenSource : `the token in ${tokenSource}`}: ${viewer.failure.message}`,
                })
              : providerAuth({
                  status: "unauthenticated",
                  host: "github.com",
                  detail: savedToken
                    ? "GitHub refused the token saved in Settings. Replace or remove it in Settings → Source control & issues."
                    : signedIn
                      ? `GitHub refused the ${appName} sign-in. Sign in again in Settings → Source control & issues.`
                      : `GitHub refused the token in ${tokenSource}. Replace it, or unset it to use \`gh auth login\`.`,
                })),
          ...accounts,
        },
      } satisfies SourceControlProviderDiscoveryItem);
    }),
    ...remoteDiscovery(api),
  } satisfies SourceControlManagedCliDiscoverySpec;
});

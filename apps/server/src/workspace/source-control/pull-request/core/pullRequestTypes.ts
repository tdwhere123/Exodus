import type {
  OrchestrationProjectShell,
  PullRequestListEntry,
  PullRequestListProjectError,
  PullRequestOperationError,
  PullRequestRef,
  PullRequestUnavailableError,
} from "@exodus/contracts/workspace";
import type { SourceControlProviderKind } from "@exodus/contracts/workspace";
import type { ProjectId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type {
  ProviderListCursor,
  PullRequestProviderApi,
} from "@exodus/source-control-core/server/PullRequestProvider";

export type PullRequestError = PullRequestUnavailableError | PullRequestOperationError;

export interface SupportedProject {
  readonly cursorKey: string;
  readonly project: OrchestrationProjectShell;
  readonly api: PullRequestProviderApi;
  readonly repository: string;
  readonly host: string;
  /** Unlike Azure repository names, remotes are unique across an organization. */
  readonly remote: string;
  readonly repositoryKey: string | null;
}

export interface PullRequestMergeEvent extends PullRequestRef {
  readonly mergedAt: string;
}

export interface WorkspaceProjects {
  readonly supported: ReadonlyArray<SupportedProject>;
  readonly unimplemented: ReadonlyMap<
    string,
    { readonly kind: SourceControlProviderKind; readonly projectCount: number }
  >;
  readonly viewerRoots: ReadonlyMap<string, ReadonlyArray<string>>;
  readonly refinedProjectIdsByHost: ReadonlyMap<string, ReadonlyArray<ProjectId>>;
}

export interface RepositoryBatch {
  readonly key: string;
  readonly entries: ReadonlyArray<PullRequestListEntry>;
  readonly errors: ReadonlyArray<PullRequestListProjectError>;
  readonly truncated: boolean;
  readonly nextCursor: string | null;
}

export interface ListCursor extends ProviderListCursor {
  readonly seenAt: ReadonlyArray<number>;
}

export type UnavailableRequirementOf = (
  kind: SourceControlProviderKind,
) => PullRequestProviderApi["unavailableRequirement"];

export const credentialNamespace = Symbol("pullRequestCredentialNamespace");

export type CredentialRef = PullRequestRef & { readonly [credentialNamespace]?: string };

export const routingCredential = Context.Reference<{
  readonly credentialFingerprint: string;
  readonly viewer: string;
} | null>(
  "@exodus/server/workspace/source-control/pull-request/core/PullRequestService/routingCredential",
  {
    defaultValue: () => null,
  },
);

export const sharedProjectReads = Context.Reference<{
  open: boolean;
  readonly reads: Map<string, Effect.Effect<WorkspaceProjects, PullRequestError>>;
} | null>(
  "@exodus/server/workspace/source-control/pull-request/core/PullRequestService/sharedProjectReads",
  {
    defaultValue: () => null,
  },
);

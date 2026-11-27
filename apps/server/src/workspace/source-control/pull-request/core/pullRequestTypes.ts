import type {
  OrchestrationProjectShell,
  PullRequestOperationError,
  PullRequestUnavailableError,
} from "@exodus/contracts/workspace";
import type { PullRequestProviderApi } from "@exodus/source-control-core/server/PullRequestProvider";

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

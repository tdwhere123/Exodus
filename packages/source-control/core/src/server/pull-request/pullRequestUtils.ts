import type {
  PullRequestMergeability,
  PullRequestMergeMethod,
  PullRequestState,
} from "@exodus/contracts/workspace";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

export function trimOptionalString(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

export function isCommitSha(value: string): boolean {
  return /^[0-9a-f]{7,64}$/i.test(value);
}

/** Normalize host timestamps to UTC for cross-host string sorting. */
export function toIsoUtc(value: string): string {
  return Option.match(DateTime.make(value), { onNone: () => value, onSome: DateTime.formatIso });
}

export function normalizeRefName(refName: string): string {
  return refName.trim().replace(/^refs\/heads\//, "");
}

export function normalizeHost(host: string): string {
  return host.trim().toLowerCase();
}

/** GitHub `MERGED`/`CLOSED` and GitLab `merged`/`closed` share this vocabulary. */
export function pullRequestStateFromHost(input: {
  readonly state?: string | null | undefined;
  readonly mergedAt?: string | null | undefined;
}): PullRequestState {
  if (trimOptionalString(input.mergedAt) !== null) return "merged";
  switch (input.state?.trim().toLowerCase()) {
    case "merged":
      return "merged";
    case "closed":
      return "closed";
    default:
      return "open";
  }
}

export function pullRequestMergeabilityFromHost(
  value: string | null | undefined,
): PullRequestMergeability {
  switch (value?.trim().toLowerCase()) {
    case "mergeable":
    case "can_be_merged":
      return "mergeable";
    case "conflicting":
    case "cannot_be_merged":
      return "conflicting";
    default:
      return "unknown";
  }
}

export function pullRequestMergeMethodFromHost(
  value: string | null | undefined,
): PullRequestMergeMethod | undefined {
  switch (value?.trim().toLowerCase()) {
    case "merge":
      return "merge";
    case "squash":
      return "squash";
    case "rebase":
      return "rebase";
    default:
      return undefined;
  }
}

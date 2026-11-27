import { makeThreadPullRequests } from "@exodus/source-control-core/shared/threadPullRequests";

import { sourceControlDefinitions } from "../../../composition/drivers/sourceControlDefinitions.ts";

export { visibleThreadPullRequests } from "@exodus/shared/threadPullRequests";

export const {
  normalizeThreadPullRequestKey,
  legacyThreadPullRequestKey,
  threadPullRequestKeysEqual,
  threadPullRequestKeyOf,
  resolveThreadPullRequestChains,
  threadPullRequestsOf,
  applyThreadPullRequestLinkUpdate,
} = makeThreadPullRequests(sourceControlDefinitions);

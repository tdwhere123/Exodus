import * as Effect from "effect/Effect";

import * as McpToolAccess from "../../../access/McpToolAccess.ts";
import { PullRequestMcpService } from "../../../../../workspace/source-control/pull-request/toolkit/PullRequestMcpService.ts";
import { listThreadPullRequests } from "../../../../../workspace/source-control/pull-request/toolkit/pullRequestMcpFormat.ts";
import { PullRequestsToolkit } from "./tools.ts";

export { listThreadPullRequests };

const make = Effect.gen(function* () {
  const service = yield* PullRequestMcpService;
  return {
    link_pull_request: McpToolAccess.writesThreads(
      (input) => [input.threadId],
      service.link_pull_request,
    ),
    link_pull_requests: McpToolAccess.writesThreads(
      (input) => [input.threadId],
      service.link_pull_requests,
    ),
    unlink_pull_request: McpToolAccess.writesThreads(
      (input) => [input.threadId],
      service.unlink_pull_request,
    ),
    unlink_pull_requests: McpToolAccess.writesThreads(
      (input) => [input.threadId],
      service.unlink_pull_requests,
    ),
    list_thread_pull_requests: McpToolAccess.reads(service.list_thread_pull_requests),
    write_pull_request_guides: McpToolAccess.writesWithCapability(
      service.write_pull_request_guides,
    ),
    read_pull_request_guide: McpToolAccess.reads(service.read_pull_request_guide),
    pull_request_read: McpToolAccess.reads(service.pull_request_read),
    pull_request_list: McpToolAccess.reads(service.pull_request_list),
    pull_request_create: McpToolAccess.writesWithCapability(service.pull_request_create),
    pull_request_update: McpToolAccess.writesWithCapability(service.pull_request_update),
    pull_request_respond: McpToolAccess.writesWithCapability(service.pull_request_respond),
    pull_request_review: McpToolAccess.writesWithCapability(service.pull_request_review),
    pull_request_merge: McpToolAccess.writesWithCapability(service.pull_request_merge),
    ci_logs: McpToolAccess.reads(service.ci_logs),
    ci_rerun: McpToolAccess.writesWithCapability(service.ci_rerun),
  } satisfies McpToolAccess.Handlers<typeof PullRequestsToolkit.tools>;
});

export const layer = McpToolAccess.toLayer(PullRequestsToolkit, make);

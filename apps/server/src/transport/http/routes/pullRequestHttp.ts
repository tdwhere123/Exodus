import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import { EnvironmentHttpApi } from "@exodus/contracts/host";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import { annotateEnvironmentRequest, requireEnvironmentScope } from "../auth/authHttp.ts";
import { traceLocalHandlerWork } from "../../../platform/http/traceRelayRequest.ts";
import * as PullRequestService from "../../../workspace/source-control/pull-request/core/PullRequestService.ts";

// Large patches benefit from HTTP compression and flow control.
export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "pullRequests",
  Effect.fnUntraced(function* (handlers) {
    const pullRequests = yield* PullRequestService.PullRequestService;
    return handlers.handle(
      "diff",
      Effect.fn("environment.pullRequests.diff")(function* (args) {
        yield* annotateEnvironmentRequest(args.endpoint.name);
        yield* requireEnvironmentScope(AuthOrchestrationReadScope);
        return yield* pullRequests.diff(args.payload).pipe(traceLocalHandlerWork);
      }),
    );
  }),
);

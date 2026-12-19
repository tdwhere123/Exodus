import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as WorkspaceThreadPullRequest from "../../../workspace/source-control/pull-request/sync/ThreadPullRequestService.ts";
import {
  sourceControlDomainEventPortLayer,
  sourceControlThreadPortLayer,
} from "./sourceControlThreadPortLive.ts";

export { projectWorkspaceMatchesSnapshot } from "../../../workspace/source-control/pull-request/sync/ThreadPullRequestService.ts";

/** Consumers: serverDependencies. Remove when thread link writes leave the engine. */
export const make = WorkspaceThreadPullRequest.make.pipe(
  Effect.provide(Layer.merge(sourceControlThreadPortLayer, sourceControlDomainEventPortLayer)),
);

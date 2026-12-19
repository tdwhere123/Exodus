import * as Layer from "effect/Layer";

import * as WorkspacePullRequestSync from "../../../workspace/source-control/pull-request/sync/PullRequestSyncReactor.ts";
import {
  sourceControlDomainEventPortLayer,
  sourceControlThreadPortLayer,
} from "../threads/sourceControlThreadPortLive.ts";

export { PullRequestSyncReactor } from "../../../workspace/source-control/pull-request/sync/PullRequestSyncReactor.ts";

/** Consumers: serverDependencies. Remove when domain events and thread links leave the engine. */
const enginePorts = Layer.merge(sourceControlThreadPortLayer, sourceControlDomainEventPortLayer);

export const layer = WorkspacePullRequestSync.layer.pipe(Layer.provide(enginePorts));

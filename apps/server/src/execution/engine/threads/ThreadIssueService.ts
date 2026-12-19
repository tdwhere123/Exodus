import * as Layer from "effect/Layer";

import * as WorkspaceThreadIssue from "../../../workspace/source-control/issue/ThreadIssueService.ts";
import { sourceControlThreadPortLayer } from "./sourceControlThreadPortLive.ts";

export {
  ThreadIssueService,
  type LinkThreadIssueInput,
  type UnlinkThreadIssueInput,
} from "../../../workspace/source-control/issue/ThreadIssueService.ts";

/** Consumers: serverDependencies. Remove when thread link writes leave the engine. */
export const layer = WorkspaceThreadIssue.layer.pipe(
  Layer.provideMerge(sourceControlThreadPortLayer),
);

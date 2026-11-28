import {
  defineSourceControlDriver,
  withOwnServices,
} from "@exodus/source-control-core/server/driver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { definition } from "../shared/definition.ts";

import * as GitLabCli from "./cli/GitLabCli.ts";
import * as GitLabPullRequestCli from "./pull-request/GitLabPullRequestCli.ts";
import * as GitLabIssueTracker from "./issue/GitLabIssueTracker.ts";
import * as GitLabPullRequestProvider from "./pull-request/GitLabPullRequestProvider.ts";
import * as GitLabSourceControlProvider from "./forge/GitLabSourceControlProvider.ts";

const services = GitLabPullRequestCli.layer.pipe(Layer.provideMerge(GitLabCli.layer));

const makeInstance = Effect.all({
  sourceControl: GitLabSourceControlProvider.make,
  discovery: Effect.succeed(GitLabSourceControlProvider.discovery),
  pullRequests: GitLabPullRequestProvider.make,
  issues: GitLabIssueTracker.make,
});

export const driver = defineSourceControlDriver({
  kind: definition.kind,
  definition,
  make: withOwnServices(makeInstance, services),
});

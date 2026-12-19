import { createPullRequestEnvironmentAtoms } from "@exodus/client-runtime/workspace/source-control/pull-request/state";

import { connectionAtomRuntime } from "~/connection/runtime";

export const pullRequestEnvironment = createPullRequestEnvironmentAtoms(
  connectionAtomRuntime,
  {},
  {
    showPendingEdits: false,
  },
);

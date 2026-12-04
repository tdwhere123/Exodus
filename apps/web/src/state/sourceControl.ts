import {
  createIssueEnvironmentAtoms,
  createIssueTrackerEnvironmentAtoms,
  createPullRequestEnvironmentAtoms,
  createSourceControlEnvironmentAtoms,
} from "@exodus/client-runtime/workspace/source-control";

import { connectionAtomRuntime } from "../connection/runtime";

export const sourceControlEnvironment = createSourceControlEnvironmentAtoms(connectionAtomRuntime);
export const pullRequestEnvironment = createPullRequestEnvironmentAtoms(
  connectionAtomRuntime,
  {},
  {
    showPendingEdits: false,
  },
);
export const issueEnvironment = createIssueEnvironmentAtoms(connectionAtomRuntime);
export const issueTrackerEnvironment = createIssueTrackerEnvironmentAtoms(connectionAtomRuntime);

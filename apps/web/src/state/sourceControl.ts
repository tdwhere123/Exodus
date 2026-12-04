import {
  createIssueEnvironmentAtoms,
  createPullRequestEnvironmentAtoms,
  createSourceControlEnvironmentAtoms,
} from "@exodus/client-runtime/workspace/source-control";

import { connectionAtomRuntime } from "../connection/runtime";

export const sourceControlEnvironment = createSourceControlEnvironmentAtoms(connectionAtomRuntime);
export const pullRequestEnvironment = createPullRequestEnvironmentAtoms(connectionAtomRuntime);
export const issueEnvironment = createIssueEnvironmentAtoms(connectionAtomRuntime);

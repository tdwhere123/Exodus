import { createIssueEnvironmentAtoms } from "@exodus/client-runtime/workspace/source-control/issue/state";

import { connectionAtomRuntime } from "~/connection/runtime";

export const issueEnvironment = createIssueEnvironmentAtoms(connectionAtomRuntime);

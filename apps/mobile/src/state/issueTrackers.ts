import { createIssueTrackerEnvironmentAtoms } from "@exodus/client-runtime/workspace/source-control/issue/trackers";

import { connectionAtomRuntime } from "../connection/runtime";

export const issueTrackerEnvironment = createIssueTrackerEnvironmentAtoms(connectionAtomRuntime);

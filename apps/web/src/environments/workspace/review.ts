import { createReviewEnvironmentAtoms } from "@exodus/client-runtime/workspace/source-control/git/review";

import { connectionAtomRuntime } from "~/connection/runtime";

export const reviewEnvironment = createReviewEnvironmentAtoms(connectionAtomRuntime);

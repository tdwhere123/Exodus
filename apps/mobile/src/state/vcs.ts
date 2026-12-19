import { createVcsActionManager } from "@exodus/client-runtime/workspace/source-control/git/vcs-action";
import { createVcsEnvironmentAtoms } from "@exodus/client-runtime/workspace/source-control/git/vcs";

import { connectionAtomRuntime } from "../connection/runtime";

export const vcsEnvironment = createVcsEnvironmentAtoms(connectionAtomRuntime);
export const vcsActionManager = createVcsActionManager(connectionAtomRuntime);

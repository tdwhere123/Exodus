import {
  createVcsActionManager,
  createVcsEnvironmentAtoms,
} from "@exodus/client-runtime/workspace/source-control";

import { connectionAtomRuntime } from "../connection/runtime";

export const vcsEnvironment = createVcsEnvironmentAtoms(connectionAtomRuntime);
export const vcsActionManager = createVcsActionManager(connectionAtomRuntime);

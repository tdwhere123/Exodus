import { createGitEnvironmentAtoms } from "@exodus/client-runtime/workspace/source-control";

import { connectionAtomRuntime } from "../connection/runtime";

export const gitEnvironment = createGitEnvironmentAtoms(connectionAtomRuntime);

import { createSourceControlEnvironmentAtoms } from "@exodus/client-runtime/workspace/source-control/forge/state";

import { connectionAtomRuntime } from "../connection/runtime";

export const sourceControlEnvironment = createSourceControlEnvironmentAtoms(connectionAtomRuntime);

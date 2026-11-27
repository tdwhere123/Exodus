import {
  createSourceControlEnvironmentAtoms,
} from "@exodus/client-runtime/workspace/source-control";

import { connectionAtomRuntime } from "../connection/runtime";

export const sourceControlEnvironment = createSourceControlEnvironmentAtoms(connectionAtomRuntime);

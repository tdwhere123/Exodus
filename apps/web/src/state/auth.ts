import { createAuthEnvironmentAtoms } from "@exodus/client-runtime/access";

import { connectionAtomRuntime } from "../connection/runtime";

export const authEnvironment = createAuthEnvironmentAtoms(connectionAtomRuntime);

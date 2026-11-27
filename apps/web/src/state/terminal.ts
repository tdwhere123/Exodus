import { createTerminalEnvironmentAtoms } from "@exodus/client-runtime/workspace";

import { connectionAtomRuntime } from "../connection/runtime";

export const terminalEnvironment = createTerminalEnvironmentAtoms(connectionAtomRuntime);

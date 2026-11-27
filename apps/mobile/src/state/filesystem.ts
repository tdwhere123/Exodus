import { createFilesystemEnvironmentAtoms } from "@exodus/client-runtime/workspace";

import { connectionAtomRuntime } from "../connection/runtime";

export const filesystemEnvironment = createFilesystemEnvironmentAtoms(connectionAtomRuntime);

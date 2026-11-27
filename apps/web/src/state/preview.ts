import { createPreviewEnvironmentAtoms } from "@exodus/client-runtime/workspace";

import { connectionAtomRuntime } from "../connection/runtime";

export const previewEnvironment = createPreviewEnvironmentAtoms(connectionAtomRuntime);

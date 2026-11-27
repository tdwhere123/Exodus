import { createEnvironmentCatalogAtoms } from "@exodus/client-runtime/host/connection";

import { connectionAtomRuntime } from "./runtime";

export const environmentCatalog = createEnvironmentCatalogAtoms(connectionAtomRuntime);

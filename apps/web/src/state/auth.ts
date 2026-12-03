import {
  createAuthEnvironmentAtoms,
  createPeerPairingCodeCommand,
} from "@exodus/client-runtime/access";

import { connectionAtomRuntime } from "../connection/runtime";

export const authEnvironment = createAuthEnvironmentAtoms(connectionAtomRuntime);
export const mintPeerPairingCode = createPeerPairingCodeCommand(connectionAtomRuntime);

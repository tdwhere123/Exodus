import { ORCHESTRATION_V2_WS_METHODS } from "@exodus/contracts/execution";
import {
  createOrchestrationEnvironmentAtoms,
} from "@exodus/client-runtime/legacy-ade/thread-controls";
import { createEnvironmentRpcCommand } from "@exodus/client-runtime/transport/rpc";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentShell } from "./shell";

export const orchestrationEnvironment = createOrchestrationEnvironmentAtoms(connectionAtomRuntime, {
  shellState: environmentShell.stateValueAtom,
});

export const threadTitlesRead = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:orchestration:thread-titles-read",
  tag: ORCHESTRATION_V2_WS_METHODS.getThreadTitles,
});

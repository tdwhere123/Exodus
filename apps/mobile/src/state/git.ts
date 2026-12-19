import { createGitEnvironmentAtoms } from "@exodus/client-runtime/workspace/source-control/git/state";
import { connectionAtomRuntime } from "../connection/runtime";

export const gitEnvironment = createGitEnvironmentAtoms(connectionAtomRuntime);

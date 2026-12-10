import {
  createEnvironmentProjectAtoms,
  createProjectEnvironmentAtoms,
} from "@exodus/client-runtime/workspace";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

class RetiredProjectCommandError extends Schema.TaggedError<RetiredProjectCommandError>()(
  "RetiredProjectCommandError",
  { message: Schema.String },
) {}

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { environmentSnapshotAtom } from "./shell";
import { serverEnvironment } from "./server";

export const environmentProjects = createEnvironmentProjectAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  snapshotAtom: environmentSnapshotAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
});
export const projectEnvironment = {
  ...createProjectEnvironmentAtoms(connectionAtomRuntime, {
    projectAtom: environmentProjects.projectAtom,
  }),
  createFromThread: {
    label: "retired:projects:create-from-thread",
    run: (_input: unknown) =>
      Effect.fail(
        new RetiredProjectCommandError({ message: "projects.createFromThread is retired." }),
      ),
  },
};

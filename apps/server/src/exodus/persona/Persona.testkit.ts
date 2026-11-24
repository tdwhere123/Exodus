import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../../config.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import * as PersonaDocuments from "./PersonaDocuments.ts";

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-persona-" });
    const configLayer = Layer.mock(ServerConfig.ServerConfig)({
      stateDir,
    } as ServerConfig.ServerConfig["Service"]);
    return Layer.mergeAll(
      PersonaDocuments.layer,
      Sqlite.layerFromPath(path.join(stateDir, "state.sqlite")),
    ).pipe(Layer.provideMerge(configLayer));
  }),
).pipe(Layer.provideMerge(NodeServices.layer));

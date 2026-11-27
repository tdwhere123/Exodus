import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import * as Sqlite from "../../../../src/platform/sqlite/Sqlite.ts";
import * as PersonaDocuments from "../../../../src/bot/persona/storage/PersonaDocuments.ts";

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-persona-" });
    const configLayer = Layer.mock(ServerConfig.ServerConfig)({
      stateDir,
    } as ServerConfig.ServerConfig["Service"]);
    return PersonaDocuments.initializedLayer.pipe(
      Layer.provideMerge(Sqlite.layerFromPath(path.join(stateDir, "state.sqlite"))),
      Layer.provideMerge(configLayer),
    );
  }),
).pipe(Layer.provideMerge(NodeServices.layer));

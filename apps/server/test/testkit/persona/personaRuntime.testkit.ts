import { layerSnapshotPersonaVersions } from "../../../src/composition/runtime/runtimeLayer.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import { admissionLayer } from "../../execution/binding/Admission.testkit.ts";
import { layerCommandHandlers } from "../../../src/composition/runtime/CommandDispatch.ts";
import { layerNoScratchProjects } from "../../access/session/Authorization.testkit.ts";
import * as SourceAuthorization from "../../../src/access/disclosure/SourceAuthorization.ts";
import * as ContextAssembler from "../../../src/execution/context/ContextAssembler.ts";
import * as PersonaLoader from "../../../src/bot/persona/service/personaLoader.ts";
import * as PersonaDocuments from "../../../src/bot/persona/storage/PersonaDocuments.ts";

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-persona-runtime-" });
    const configLayer = Layer.mock(ServerConfig.ServerConfig)({
      stateDir,
    } as ServerConfig.ServerConfig["Service"]);
    const documents = PersonaDocuments.layer;
    const sourceAuthorization = SourceAuthorization.layer.pipe(
      Layer.provide(layerNoScratchProjects),
    );
    return Layer.mergeAll(
      documents,
      layerSnapshotPersonaVersions.pipe(Layer.provide(documents)),
      layerCommandHandlers.pipe(Layer.provide(documents)),
      ContextAssembler.layer.pipe(
        Layer.provide(PersonaLoader.layer),
        Layer.provide(SecureRandom.layerWebCrypto),
        Layer.provide(sourceAuthorization),
        Layer.provide(documents),
      ),
      sourceAuthorization,
      admissionLayer.pipe(Layer.provide(layerSnapshotPersonaVersions.pipe(Layer.provide(documents)))),
    ).pipe(
      Layer.provideMerge(Sqlite.layerFromPath(path.join(stateDir, "state.sqlite"))),
      Layer.provideMerge(configLayer),
    );
  }),
).pipe(Layer.provideMerge(NodeServices.layer));

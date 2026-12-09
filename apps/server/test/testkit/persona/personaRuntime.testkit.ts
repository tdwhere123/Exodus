import {
  layerSnapshotPersonaVersions,
  layerWorkerSnapshotAccess,
} from "../../../src/composition/runtime/runtimePorts.ts";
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
import {
  layerAccessPorts,
  layerNoScratchProjects,
} from "../../access/session/Authorization.testkit.ts";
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
    const snapshotPersonas = layerSnapshotPersonaVersions.pipe(Layer.provide(documents));
    const admission = admissionLayer.pipe(Layer.provideMerge(snapshotPersonas));
    const accessPorts = layerAccessPorts.pipe(
      Layer.provide(Layer.merge(admission, layerNoScratchProjects)),
    );
    const sourceAuthorization = Layer.merge(
      SourceAuthorization.layer.pipe(Layer.provide(accessPorts)),
      accessPorts,
    );
    return Layer.mergeAll(
      documents,
      snapshotPersonas,
      layerWorkerSnapshotAccess,
      layerCommandHandlers.pipe(Layer.provide(documents)),
      ContextAssembler.layer.pipe(
        Layer.provide(PersonaLoader.layer),
        Layer.provide(SecureRandom.layerWebCrypto),
        Layer.provide(sourceAuthorization),
        Layer.provide(documents),
      ),
      sourceAuthorization,
      admission,
    ).pipe(
      Layer.provideMerge(Sqlite.layerFromPath(path.join(stateDir, "state.sqlite"))),
      Layer.provideMerge(configLayer),
    );
  }),
).pipe(Layer.provideMerge(NodeServices.layer));

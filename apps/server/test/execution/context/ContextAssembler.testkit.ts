import { Revision, SourceId } from "@exodus/contracts/protocol/identity";
import type { InternalFault } from "@exodus/contracts/protocol/command";
import type { SourceRef } from "@exodus/contracts/source";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SecureRandom from "effect/crypto/SecureRandom";

import {
  insertSource,
  layer as authorizationFixture,
  mainCaller,
  projectA,
} from "../../access/session/Authorization.testkit.ts";
import * as ContextAssembler from "../../../src/execution/context/ContextAssembler.ts";
import type {
  ContextAssemblyInput,
  LoadPersonaContext,
  PersonaContextMaterial,
} from "../../../src/execution/context/contextMaterial.ts";

export const persona = {
  personaVersionRefs: {
    publicBaselineVersion: Revision.make(1),
    aboutMeVersion: Revision.make(2),
    selfAgreementVersion: Revision.make(3),
    selfHabitsVersion: Revision.make(4),
  },
  publicBaseline: "PUBLIC baseline content",
  aboutMe: "ABOUT user content",
  selfAgreement: "AGREEMENT durable content",
  selfHabits: "HABIT durable content",
} satisfies PersonaContextMaterial;

export const input = {
  caller: mainCaller,
  personaVersionRefs: persona.personaVersionRefs,
  capabilities: { allowedToolIds: [] },
  budget: {
    totalBudget: 8_000,
    reservedOutputBudget: 800,
    maxStableSectionBudget: 3_000,
    maxPersonaDocumentChars: 1_000,
  },
  current: { author: { kind: "user" }, text: "CURRENT user content" },
} satisfies ContextAssemblyInput;

export const fixtureFault = { _tag: "internal_fault" } satisfies InternalFault;

export function layerWithPersona(load: LoadPersonaContext) {
  return ContextAssembler.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        authorizationFixture,
        Layer.succeed(ContextAssembler.PersonaContextLoader, { load }),
        SecureRandom.layerWebCrypto,
      ),
    ),
  );
}

export const layer = layerWithPersona(() => Effect.succeed(persona));

export function projectSource(id: string, projectId = projectA): SourceRef {
  return {
    sourceId: SourceId.make(id),
    revision: Revision.make(1),
    owner: { kind: "project", projectId },
    locator: { kind: "project_file", projectId, path: `${id}.md` },
    author: { kind: "user" },
    digest: "digest",
    publicationStatus: "committed",
    createdAt: "2026-11-20T00:00:00.000Z",
    deletedAt: null,
  };
}

export const persistProjectSource = Effect.fn("ContextFixture.persistProjectSource")(function* (
  source: SourceRef,
) {
  if (source.locator.kind !== "project_file") return yield* Effect.die("Expected a project file");
  const { projectId, path } = source.locator;
  yield* insertSource({
    sourceId: source.sourceId,
    ownerKind: "project",
    ownerId: projectId,
    nativeKind: "project_file",
    scopeId: projectId,
    nativeId: path,
  });
});

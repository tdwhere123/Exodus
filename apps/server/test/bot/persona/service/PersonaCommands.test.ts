import { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  EditAboutMeCommand,
  ResetPersonaDocumentCommand,
  PERSONA_DOCUMENT_MAX_BYTES,
  type PersonaCommand,
} from "@exodus/contracts/bot";
import { RequestId, Revision } from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { ServerConfig } from "../../../../src/platform/config/ServerConfig.ts";
import { admissionLayer } from "../../../execution/binding/Admission.testkit.ts";
import { operatorPrincipal } from "../../../access/session/Authorization.testkit.ts";
import {
  layerCommandHandlers,
  makeCommandDispatch,
} from "../../../../src/composition/runtime/CommandDispatch.ts";
import { buildPersonaCommandWrite } from "../../../../src/bot/persona/service/PersonaCommands.ts";
import { layer } from "../storage/Persona.testkit.ts";
import { PersonaDocuments } from "../../../../src/bot/persona/storage/PersonaDocuments.ts";
import {
  blobRelativePath,
  PERSONA_DIRECTORY,
} from "../../../../src/bot/persona/storage/PersonaFiles.ts";

const decodeEnvelope = Schema.decodeUnknownSync(CommandEnvelope);

const makePersonaEnvelope = <K extends PersonaCommand["command"]>(
  command: K,
  payload: CommandEnvelope<K>["payload"],
): CommandEnvelope<K> =>
  ({
    requestId: RequestId.make(`request:${command}`),
    command,
    payload,
  }) as CommandEnvelope<K>;

describe("persona command handlers", () => {
  it.effect("replays a committed edit receipt without republishing the blob", () =>
    Effect.gen(function* () {
      const dispatch = yield* makeCommandDispatch(operatorPrincipal);
      const request = makePersonaEnvelope(EditAboutMeCommand, {
        expectedRevision: null,
        content: "remember",
      });
      const receipt = yield* dispatch(request);
      expect(receipt.outcome.kind).toBe("success");
      const documents = yield* PersonaDocuments;
      const view = yield* documents.readDocument({ kind: "about_me" });
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { stateDir } = yield* ServerConfig;
      const blob = path.join(
        stateDir,
        PERSONA_DIRECTORY,
        blobRelativePath({ kind: "user" }, "about_me", view.digest!),
      );
      yield* fs.remove(blob);
      expect(yield* dispatch(request)).toEqual(receipt);
      expect(yield* fs.exists(blob)).toBe(false);
    }).pipe(
      Effect.provide(
        Layer.merge(layerCommandHandlers, admissionLayer).pipe(Layer.provideMerge(layer)),
      ),
    ),
  );
  it.effect(
    "rejects spoofed actor payloads at decode and commits using authenticated user actor",
    () =>
      Effect.gen(function* () {
        expect(() =>
          decodeEnvelope({
            requestId: RequestId.make(`request:${EditAboutMeCommand}`),
            command: EditAboutMeCommand,
            payload: {
              actor: { kind: "bot" },
              expectedRevision: null,
              content: "I keep notes short.",
            },
          }),
        ).toThrow();
        const documents = yield* PersonaDocuments;
        const allowed = yield* buildPersonaCommandWrite(
          documents,
          makePersonaEnvelope(EditAboutMeCommand, {
            expectedRevision: null,
            content: "I keep notes short.",
          }),
        );
        expect(allowed.value).toEqual({
          kind: "committed",
          selector: { kind: "about_me" },
          revision: 1,
        });
        expect(yield* documents.readDocument({ kind: "about_me" })).toMatchObject({
          triggerSource: "user_edit",
          content: "I keep notes short.",
        });
      }).pipe(Effect.provide(layer)),
  );

  it.effect("preserves the document-size error and refuses edits to the public baseline", () =>
    Effect.gen(function* () {
      const documents = yield* PersonaDocuments;
      const tooLarge = yield* Effect.flip(
        buildPersonaCommandWrite(
          documents,
          makePersonaEnvelope(EditAboutMeCommand, {
            expectedRevision: null,
            content: "x".repeat(PERSONA_DOCUMENT_MAX_BYTES + 1),
          }),
        ),
      );
      expect(tooLarge).toMatchObject({
        _tag: "PersonaDocumentTooLargeError",
        maxBytes: PERSONA_DOCUMENT_MAX_BYTES,
      });
      const reset = yield* Effect.flip(
        buildPersonaCommandWrite(
          documents,
          makePersonaEnvelope(ResetPersonaDocumentCommand, {
            selector: { kind: "public_baseline" },
            expectedRevision: Revision.make(1),
          }),
        ),
      );
      expect(reset).toEqual({ _tag: "permission_denied" });
    }).pipe(Effect.provide(layer)),
  );
});

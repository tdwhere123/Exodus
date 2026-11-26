import {
  EditAboutMeCommand,
  RequestId,
  ResetPersonaDocumentCommand,
  PERSONA_DOCUMENT_MAX_BYTES,
  type CommandEnvelope,
} from "@exodus/contracts/exodus";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { ServerConfig } from "../../../src/config.ts";
import { admissionLayer } from "../admission/Admission.testkit.ts";
import { layerCommandHandlers, makeCommandDispatch } from "../../../src/exodus/admission/CommandDispatch.ts";
import { makePersonaCommandHandlers } from "../../../src/exodus/persona/PersonaCommands.ts";
import { layer } from "./Persona.testkit.ts";
import { PersonaDocuments } from "../../../src/exodus/persona/PersonaDocuments.ts";
import { blobRelativePath, PERSONA_DIRECTORY } from "../../../src/exodus/persona/PersonaFiles.ts";

const envelope = (command: string, payload: CommandEnvelope["payload"]): CommandEnvelope => ({
  requestId: RequestId.make(`request:${command}`),
  expectedVersion: null,
  command,
  payload,
});

describe("persona command handlers", () => {
  it.effect("replays a committed edit receipt without republishing the blob", () =>
    Effect.gen(function* () {
      const dispatch = yield* makeCommandDispatch();
      const request = envelope(EditAboutMeCommand, { expectedRevision: null, content: "remember" });
      const receipt = yield* dispatch(request);
      expect(receipt.outcome.kind).toBe("success");
      const documents = yield* PersonaDocuments;
      const view = yield* documents.readDocument({ kind: "about_me" });
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { stateDir } = yield* ServerConfig;
      const blob = path.join(stateDir, PERSONA_DIRECTORY, blobRelativePath({ kind: "user" }, "about_me", view.digest!));
      yield* fs.remove(blob);
      expect(yield* dispatch(request)).toEqual(receipt);
      expect(yield* fs.exists(blob)).toBe(false);
    }).pipe(Effect.provide(Layer.merge(layerCommandHandlers, admissionLayer).pipe(Layer.provideMerge(layer)))),
  );
  it.effect("uses the authenticated user actor and returns only revision identity", () =>
    Effect.gen(function* () {
      const documents = yield* PersonaDocuments;
      const handlers = makePersonaCommandHandlers(documents);
      const allowed = yield* handlers.get(EditAboutMeCommand)!(
        envelope(EditAboutMeCommand, {
          actor: { kind: "bot" },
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
      const handlers = makePersonaCommandHandlers(yield* PersonaDocuments);
      const tooLarge = yield* Effect.flip(
        handlers.get(EditAboutMeCommand)!(
          envelope(EditAboutMeCommand, {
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
        handlers.get(ResetPersonaDocumentCommand)!(
          envelope(ResetPersonaDocumentCommand, {
            selector: { kind: "public_baseline" },
            expectedRevision: 1,
          }),
        ),
      );
      expect(reset).toEqual({ _tag: "permission_denied" });
    }).pipe(Effect.provide(layer)),
  );
});
